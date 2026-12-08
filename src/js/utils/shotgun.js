/**
 * STAGE//OS Shotgun Smartboard Integration (API + Spreadsheet Importer)
 * - Uses /api/shotgun/organizers/:organizerId/events (upcoming + ?past_events=true)
 * - Uses electronAPI.shotgunRequest (main-process HTTPS proxy, zero CORS)
 *   with graceful fetch fallback in browser contexts.
 * - Accurately resolves sold ticket counts (including capacity - left fallback and
 *   backfill from imported orders/tickets), separates embedded promoter labels into
 *   project.finance.promoters, and deduplicates lots cleanly.
 */
import { uid, todayLocalYMD } from "./helpers.js";

const SHOTGUN_BASE_URL = "https://smartboard-api.shotgun.live";

const PROMOTER_KEYWORDS = "(?:promoter|promotora|promoters|promo|comiss[aá]ri[oa]|divulgador(?:a)?|embaixador(?:a)?|vendedor(?:a)?|afiliad[oa]|affiliate|ambassador|rep|equipe|time|cupom|coupon|c[oó]digo|code|link|via|por)";

function extractOrganizerIdFromJwt(apiKey) {
  try {
    const parts = String(apiKey || "").trim().split(".");
    if (parts.length < 2) return "";
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const pad = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const json = typeof atob === "function"
      ? atob(pad)
      : Buffer.from(pad, "base64").toString("utf-8");
    const payload = JSON.parse(json);
    const id = payload?.organizerId ?? payload?.organizer_id ?? "";
    return id ? String(id) : "";
  } catch {
    return "";
  }
}

async function shotgunApiCall(path, { method = "GET", query = {}, apiKey = "" } = {}) {
  const key = String(apiKey || "").trim();
  if (!key) return { ok: false, status: 401, data: null, error: "Chave de API Shotgun não configurada." };

  if (typeof window !== "undefined" && window.electronAPI?.shotgunRequest) {
    return window.electronAPI.shotgunRequest({ baseUrl: SHOTGUN_BASE_URL, path, method, query, apiKey: key });
  }

  // In browser/web mode, route through the same-origin server proxy to avoid CORS blocks
  if (typeof window !== "undefined" && /^https?:$/i.test(window.location?.protocol || "")) {
    try {
      const res = await fetch("/api/shotgun/request", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({
          baseUrl: SHOTGUN_BASE_URL,
          path,
          method,
          query,
          apiKey: key
        })
      });
      const payload = await res.json().catch(() => null);
      if (payload && typeof payload === "object" && "ok" in payload) {
        return payload;
      }
      return { ok: res.ok, status: res.status, data: payload, error: res.ok ? null : `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, status: 0, data: null, error: err?.message || "Erro ao comunicar com o servidor proxy Shotgun." };
    }
  }

  try {
    const url = new URL(path, SHOTGUN_BASE_URL);
    for (const [k, v] of Object.entries(query || {})) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    }
    if (!url.searchParams.has("key")) url.searchParams.set("key", key);
    const res = await fetch(url.toString(), {
      method,
      headers: { Accept: "application/json" }
    });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data, error: res.ok ? null : `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, status: 0, data: null, error: err?.message || "Erro de rede Shotgun." };
  }
}

function extractArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  return payload.data || payload.events || payload.items || payload.results || payload.tickets || payload.orders || [];
}

function normalizePhoneDigits(p) {
  return String(p || "").replace(/\D/g, "");
}

function toFiniteNumber(val) {
  if (val === null || val === undefined || val === "") return null;
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  const n = parseLocalizedNum(val);
  return Number.isFinite(n) ? n : null;
}

function firstNumeric(obj, keys = []) {
  if (!obj || typeof obj !== "object") return null;
  for (const k of keys) {
    if (k.includes(".")) {
      const [p1, p2] = k.split(".");
      const v = toFiniteNumber(obj?.[p1]?.[p2]);
      if (v !== null) return v;
    } else {
      const v = toFiniteNumber(obj[k]);
      if (v !== null) return v;
    }
  }
  return null;
}

/**
 * Normalizes a lot title into a canonical deduplication key:
 * - accent-insensitive, case-insensitive
 * - normalizes Portuguese ordinals (1º / 1° / 1o -> 1)
 * - collapses separators and extra whitespace
 */
export function normalizeLotKey(title) {
  return String(title || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(\d+)\s*[º°o]\b/g, "$1")
    .replace(/[–—|_•/]+/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function cleanDisplayLabel(s) {
  return String(s || "")
    .replace(/^[\s\-–—|:•/]+/, "")
    .replace(/[\s\-–—|:•/]+$/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function looksLikeLotLabel(s) {
  return /\b(lote|lot|tier|batch|pista|vip|camarote|backstage|early\s*bird|pre[- ]?venda|presale|ingresso|entrada|pass|combo|meia|inteira|solid[aá]ri[oa]|cortesia|lista|free|regular|standard|arena|front\s*stage|mesa|open\s*bar|1[º°o]?|2[º°o]?|3[º°o]?|4[º°o]?)\b/i.test(String(s || ""));
}

/**
 * Separates a deal/lot title from embedded promoter info, returning
 * `{ lotTitle, promoterName }`.
 * Handles:
 * - explicit promoter metadata (from deal object or CSV promoter column)
 * - "1º Lote - Promoter João", "1º Lote (Promo Maria)", "1º Lote | Comissário Carlos"
 * - "Promoter Ana - 2º Lote", "Promo Lucas: Lote 1"
 * - "1º Lote - João Silva" when `explicitPromoter` matches "João Silva"
 */
export function extractLotAndPromoter(rawTitle = "", explicitPromoter = "") {
  let title = cleanDisplayLabel(rawTitle);
  let promoter = cleanDisplayLabel(explicitPromoter);

  if (!title) {
    return { lotTitle: "Ingresso Shotgun", promoterName: promoter };
  }

  // 1) Parenthetical or bracketed promoter tag: "1º Lote (Promoter João)" or "1º Lote [Promo Ana]"
  const parenRe = new RegExp(`\\s*[\\(\\[]\\s*${PROMOTER_KEYWORDS}\\s*[:\\-–—]?\\s*([^\\)\\]]+?)\\s*[\\)\\]]`, "i");
  const parenMatch = title.match(parenRe);
  if (parenMatch) {
    if (!promoter) promoter = cleanDisplayLabel(parenMatch[1]);
    title = cleanDisplayLabel(title.replace(parenMatch[0], " "));
  }

  // 2) Suffix after separator: "1º Lote - Promoter João" / "1º Lote | Comissário Maria" / "1º Lote • Promo Ana"
  const suffixRe = new RegExp(`\\s*(?:[-–—|•/]|\\s+)\\s*${PROMOTER_KEYWORDS}\\s*[:\\-–—]?\\s*([^\\-–—|•/]+)$`, "i");
  const suffixMatch = title.match(suffixRe);
  if (suffixMatch) {
    const candidateLot = cleanDisplayLabel(title.slice(0, suffixMatch.index));
    const candidatePromo = cleanDisplayLabel(suffixMatch[1]);
    if (candidateLot && candidatePromo) {
      title = candidateLot;
      if (!promoter) promoter = candidatePromo;
    }
  }

  // 3) Prefix before separator: "Promoter João - 1º Lote" / "Promo Ana: Pista"
  const prefixRe = new RegExp(`^${PROMOTER_KEYWORDS}\\s*[:\\-–—]?\\s*(.+?)\\s*[-–—|•/:]\\s*(.+)$`, "i");
  const prefixMatch = title.match(prefixRe);
  if (prefixMatch) {
    const candidatePromo = cleanDisplayLabel(prefixMatch[1]);
    const candidateLot = cleanDisplayLabel(prefixMatch[2]);
    if (candidateLot && candidatePromo) {
      title = candidateLot;
      if (!promoter) promoter = candidatePromo;
    }
  }

  // 4) Trailing standalone keyword marker like "1º Lote (Promoter)" without a name
  const bareMarkerRe = new RegExp(`\\s*[\\(\\[]?\\s*${PROMOTER_KEYWORDS}\\s*[\\)\\]]?$`, "i");
  if (bareMarkerRe.test(title)) {
    const stripped = cleanDisplayLabel(title.replace(bareMarkerRe, ""));
    if (stripped) title = stripped;
  }

  // 5) If an explicit promoter name is known and also appended/prepended inside the deal title, strip it out
  if (promoter) {
    const escapedPromo = promoter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const stripParenPromo = new RegExp(`\\s*[\\(\\[]\\s*${escapedPromo}\\s*[\\)\\]]`, "i");
    const stripTrailPromo = new RegExp(`\\s*[-–—|•/:]\\s*${escapedPromo}$`, "i");
    const stripLeadPromo = new RegExp(`^${escapedPromo}\\s*[-–—|•/:]\\s*`, "i");

    let next = title;
    if (stripParenPromo.test(next)) next = cleanDisplayLabel(next.replace(stripParenPromo, " "));
    if (stripTrailPromo.test(next)) next = cleanDisplayLabel(next.replace(stripTrailPromo, " "));
    if (stripLeadPromo.test(next)) next = cleanDisplayLabel(next.replace(stripLeadPromo, " "));
    if (next) title = next;
  }

  // 6) Handle "1º Lote - @joaosilva" (social handle as promoter)
  const handleTrail = title.match(/^(.+?)\s*[-–—|•/]\s*@([A-Za-z0-9._-]{2,})$/);
  if (handleTrail && looksLikeLotLabel(handleTrail[1])) {
    title = cleanDisplayLabel(handleTrail[1]);
    if (!promoter) promoter = `@${handleTrail[2]}`;
  }

  // Clean promoter if it accidentally starts with a keyword like "Promoter: João"
  if (promoter) {
    const cleanPromoRe = new RegExp(`^${PROMOTER_KEYWORDS}\\s*[:\\-–—]?\\s*`, "i");
    const strippedPromo = cleanDisplayLabel(promoter.replace(cleanPromoRe, ""));
    if (strippedPromo) promoter = strippedPromo;
  }

  return {
    lotTitle: title || "Ingresso Shotgun",
    promoterName: promoter
  };
}

/**
 * Resolves capacity, remaining tickets, and sold tickets for a Shotgun deal/ticket tier.
 * Fixes deals that show 0 sold when the API provides `quantity` + `leftTicketsCount`/`remaining`
 * or nested `stats` / camelCase / snake_case sold fields.
 */
export function resolveDealSoldCount(deal = {}) {
  const capacity = Math.max(0, Math.round(firstNumeric(deal, [
    "quantity",
    "capacity",
    "stock",
    "initial_quantity",
    "initialQuantity",
    "total_quantity",
    "totalQuantity",
    "max_quantity",
    "maxQuantity",
    "nb_tickets",
    "nbTickets",
    "stats.quantity",
    "stats.capacity",
    "stats.total"
  ]) ?? 0));

  const explicitSold = firstNumeric(deal, [
    "sold",
    "sold_count",
    "soldCount",
    "sold_tickets_count",
    "soldTicketsCount",
    "quantity_sold",
    "quantitySold",
    "tickets_sold",
    "ticketsSold",
    "nb_sold",
    "nbSold",
    "purchased",
    "purchased_count",
    "purchasedCount",
    "booked",
    "booked_count",
    "bookedCount",
    "orders_count",
    "ordersCount",
    "stats.sold",
    "stats.sold_count",
    "stats.soldCount",
    "stats.sold_tickets_count",
    "stats.soldTicketsCount"
  ]);

  const left = firstNumeric(deal, [
    "leftTicketsCount",
    "left_tickets_count",
    "left_tickets",
    "leftTickets",
    "remaining",
    "remaining_quantity",
    "remainingQuantity",
    "available",
    "available_quantity",
    "availableQuantity",
    "stock_left",
    "stockLeft",
    "left",
    "stats.left",
    "stats.remaining",
    "stats.available"
  ]);

  let sold = explicitSold !== null ? Math.max(0, Math.round(explicitSold)) : 0;
  // When API omits `sold` (or reports 0) while providing capacity + remaining tickets, infer sold = capacity - left
  if (sold === 0 && capacity > 0 && left !== null && left >= 0 && left <= capacity) {
    sold = Math.max(0, Math.round(capacity - left));
  }
  // If sold > capacity (e.g. capacity omitted), adjust capacity floor cleanly
  const finalCapacity = capacity > 0 ? Math.max(capacity, sold) : 0;

  return {
    sold,
    capacity: finalCapacity,
    left: left !== null ? Math.max(0, Math.round(left)) : Math.max(0, finalCapacity - sold)
  };
}

/**
 * Merges duplicate lots using `normalizeLotKey`, summing sold & capacity and
 * computing a weighted average price while preserving the cleanest lot title.
 */
export function mergeDeduplicatedLots(rawLots = []) {
  const byKey = new Map();

  for (const item of rawLots || []) {
    if (!item) continue;
    const rawTitle = cleanDisplayLabel(item.title || item.name || "Lote Shotgun");
    const key = normalizeLotKey(rawTitle) || `lot-${byKey.size + 1}`;
    const sold = Math.max(0, Math.round(Number(item.sold) || 0));
    const capacity = Math.max(0, Math.round(Number(item.capacity) || 0));
    const price = Math.max(0, Number(item.price) || 0);
    const revenue = Number.isFinite(Number(item.revenue)) && Number(item.revenue) > 0
      ? Number(item.revenue)
      : (sold * price);

    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, {
        id: item.id || `SG-L${byKey.size + 1}`,
        key,
        title: rawTitle,
        sold,
        capacity,
        price,
        revenue,
        sourceIds: item.id ? [String(item.id)] : [],
        promoters: new Set(item.promoterName ? [item.promoterName] : [])
      });
    } else {
      prev.sold += sold;
      prev.capacity += capacity;
      prev.revenue += revenue;
      if (item.id && !prev.sourceIds.includes(String(item.id))) {
        prev.sourceIds.push(String(item.id));
      }
      if (item.promoterName) prev.promoters.add(item.promoterName);
      // Prefer shorter, cleaner title without redundant suffixes
      if (rawTitle.length > 0 && rawTitle.length < prev.title.length) {
        prev.title = rawTitle;
      }
      if (prev.sold > 0 && prev.revenue > 0) {
        prev.price = Math.round((prev.revenue / prev.sold) * 100) / 100;
      } else if (prev.price <= 0 && price > 0) {
        prev.price = price;
      }
    }
  }

  return Array.from(byKey.values()).map((l, idx) => ({
    id: l.id || `SG-L${idx + 1}`,
    title: l.title,
    sold: l.sold,
    capacity: l.capacity > 0 ? Math.max(l.capacity, l.sold) : 0,
    price: l.sold > 0 && l.revenue > 0
      ? Math.round((l.revenue / l.sold) * 100) / 100
      : Math.round((l.price || 0) * 100) / 100,
    sourceIds: l.sourceIds,
    promoters: Array.from(l.promoters)
  }));
}

/**
 * Backfills lot `sold` counts from valid order/ticket rows when API deal sold counters
 * are 0 or under-reported.
 */
export function backfillLotSalesFromOrders(lots = [], orders = []) {
  if (!Array.isArray(orders) || !orders.length) return lots;

  const countsByKey = new Map();
  for (const ord of orders) {
    if (!ord) continue;
    const status = String(ord.status || "valid").toLowerCase();
    if (/refund|cancel|estorn|invalid|void|chargeback/.test(status)) continue;
    const rawDeal = ord.deal?.title || ord.deal?.name || ord.deal_title || ord.ticket_type || ord.lot || "";
    const explicitPromo = ord.promoter || ord.promoter_name || ord.utm_source || "";
    const { lotTitle } = extractLotAndPromoter(rawDeal, explicitPromo);
    const key = normalizeLotKey(lotTitle);
    if (!key) continue;
    const qty = Math.max(1, Math.round(Number(ord.quantity ?? ord.qty ?? 1) || 1));
    const unitPrice = Math.max(0, Number(ord.price ?? ord.amount ?? ord.total ?? 0));
    const cur = countsByKey.get(key) || { title: lotTitle, sold: 0, revenue: 0 };
    cur.sold += qty;
    cur.revenue += unitPrice * (ord.total !== undefined && qty > 1 ? 1 : qty);
    countsByKey.set(key, cur);
  }

  const result = lots.map(l => {
    const key = normalizeLotKey(l.title);
    const found = countsByKey.get(key);
    if (!found) return l;
    countsByKey.delete(key);
    const nextSold = Math.max(Number(l.sold) || 0, found.sold);
    const nextPrice = l.price > 0 ? l.price : (found.sold > 0 ? Math.round((found.revenue / found.sold) * 100) / 100 : 0);
    return {
      ...l,
      sold: nextSold,
      capacity: l.capacity > 0 ? Math.max(l.capacity, nextSold) : 0,
      price: nextPrice
    };
  });

  // Add any lots discovered only in orders
  let extraIdx = result.length + 1;
  for (const [, found] of countsByKey.entries()) {
    result.push({
      id: `SG-L${extraIdx++}`,
      title: found.title,
      sold: found.sold,
      capacity: 0,
      price: found.sold > 0 ? Math.round((found.revenue / found.sold) * 100) / 100 : 0
    });
  }

  return mergeDeduplicatedLots(result);
}

function resolveDealPrice(d) {
  const raw = firstNumeric(d, [
    "price",
    "unit_price",
    "unitPrice",
    "ticket_price",
    "ticketPrice",
    "face_value",
    "faceValue",
    "amount",
    "price_cents",
    "priceCents"
  ]);
  if (raw === null) return 0;
  // Handle cents-only fields when explicit *_cents was the only value present
  if (d.price === undefined && d.unit_price === undefined && d.unitPrice === undefined && (d.price_cents !== undefined || d.priceCents !== undefined)) {
    return Math.round(raw) / 100;
  }
  return Math.max(0, raw);
}

function extractDealPromoterMeta(d) {
  if (!d || typeof d !== "object") return "";
  const candidates = [
    d.promoter?.name,
    typeof d.promoter === "string" ? d.promoter : "",
    d.promoter_name,
    d.promoterName,
    d.ambassador?.name,
    typeof d.ambassador === "string" ? d.ambassador : "",
    d.affiliate_name,
    d.affiliateName,
    d.channel_name,
    d.channelName,
    d.tracking_name,
    d.trackingName,
    d.tracking_code,
    d.trackingCode,
    d.utm_source,
    d.utmSource
  ];
  for (const c of candidates) {
    const clean = cleanDisplayLabel(c);
    if (clean && !/^(shotgun|direct|organic|web|app|instagram|facebook)$/i.test(clean)) {
      return clean;
    }
  }
  return "";
}

export function normalizeShotgunEvent(ev) {
  if (!ev || typeof ev !== "object") return null;
  const rawDeals = Array.isArray(ev.deals)
    ? ev.deals
    : (Array.isArray(ev.tickets) ? ev.tickets : (Array.isArray(ev.products) ? ev.products : []));

  const promoterAgg = new Map();
  const normalizedRawLots = [];

  for (const d of rawDeals) {
    if (!d || typeof d !== "object") continue;
    const rawTitle = String(d.name || d.title || d.label || "Lote Shotgun");
    const metaPromoter = extractDealPromoterMeta(d);
    const { lotTitle, promoterName } = extractLotAndPromoter(rawTitle, metaPromoter);
    const { sold, capacity } = resolveDealSoldCount(d);
    const price = resolveDealPrice(d);

    normalizedRawLots.push({
      id: String(d.product_id ?? d.productId ?? d.id ?? uid("SG-L")),
      title: lotTitle,
      price,
      sold,
      capacity,
      promoterName
    });

    if (promoterName) {
      const pKey = normalizeLotKey(promoterName);
      const cur = promoterAgg.get(pKey) || { name: promoterName, sold: 0, revenue: 0 };
      cur.sold += sold;
      cur.revenue += sold * price;
      promoterAgg.set(pKey, cur);
    }
  }

  const deals = mergeDeduplicatedLots(normalizedRawLots);
  const promoters = Array.from(promoterAgg.values()).map(p => ({
    name: p.name,
    sold: p.sold,
    revenue: Math.round(p.revenue * 100) / 100,
    ticketValue: p.sold > 0 ? Math.round((p.revenue / p.sold) * 100) / 100 : 0
  }));

  const dealSoldSum = deals.reduce((a, d) => a + Number(d.sold || 0), 0);
  const dealCapSum = deals.reduce((a, d) => a + Number(d.capacity || 0), 0);

  const eventExplicitSold = firstNumeric(ev, [
    "sold",
    "sold_count",
    "soldCount",
    "sold_tickets_count",
    "soldTicketsCount",
    "tickets_sold",
    "ticketsSold",
    "attendees_count",
    "attendeesCount",
    "stats.sold"
  ]) ?? 0;

  const eventCap = Math.max(
    dealCapSum,
    firstNumeric(ev, ["capacity", "max_capacity", "maxCapacity", "total_tickets", "totalTickets", "quantity"]) ?? 0
  );

  const eventLeft = firstNumeric(ev, [
    "leftTicketsCount",
    "left_tickets_count",
    "left_tickets",
    "remaining_tickets",
    "remainingTickets"
  ]);

  let sold = Math.max(dealSoldSum, Math.round(eventExplicitSold));
  if (sold === 0 && eventCap > 0 && eventLeft !== null && eventLeft >= 0 && eventLeft <= eventCap) {
    sold = Math.max(0, Math.round(eventCap - eventLeft));
  }

  // If event-level sold is positive and there's a single lot still at 0, attribute it accurately
  if (dealSoldSum === 0 && sold > 0 && deals.length === 1) {
    deals[0].sold = sold;
    if (deals[0].capacity > 0) deals[0].capacity = Math.max(deals[0].capacity, sold);
  }

  return {
    id: String(ev.id ?? ev.event_id ?? ev.eventId ?? ""),
    name: String(ev.name || ev.title || "Evento Shotgun"),
    startTime: String(ev.startTime || ev.start_time || ev.date || "").slice(0, 10),
    endTime: String(ev.endTime || ev.end_time || "").slice(0, 10),
    venue: String(ev.geolocation?.venue || ev.geolocation?.city || ev.venue?.name || ev.venue || ev.city || ""),
    sold,
    capacity: eventCap,
    leftTicketsCount: eventLeft !== null ? Math.max(0, Math.round(eventLeft)) : Math.max(0, eventCap - sold),
    deals,
    promoters
  };
}

/**
 * Lists upcoming and past events from Shotgun Smartboard API (/api/shotgun/organizers/:id/events).
 */
export async function fetchShotgunEvents(apiKey, organizerId) {
  const orgId = String(organizerId || "").trim() || extractOrganizerIdFromJwt(apiKey);
  if (!orgId) {
    return { ok: false, events: [], error: "Informe o Organizer ID da Shotgun." };
  }

  const basePath = `/api/shotgun/organizers/${encodeURIComponent(orgId)}/events`;
  const [upcomingRes, pastRes] = await Promise.all([
    shotgunApiCall(basePath, { apiKey }),
    shotgunApiCall(basePath, { query: { past_events: "true" }, apiKey })
  ]);

  if (!upcomingRes.ok && !pastRes.ok) {
    const failed = !upcomingRes.ok ? upcomingRes : pastRes;
    const statusPart = failed.status ? `HTTP ${failed.status}` : "sem resposta";
    return {
      ok: false,
      events: [],
      status: failed.status || 0,
      endpoint: basePath,
      error: `${failed.error || "Não foi possível consultar eventos na Shotgun."} (${statusPart} em ${SHOTGUN_BASE_URL}${basePath}). Confira a chave e o Organizer ID em Configurações → Shotgun.`
    };
  }

  const merged = new Map();
  for (const raw of [...extractArray(upcomingRes.data), ...extractArray(pastRes.data)]) {
    const norm = normalizeShotgunEvent(raw);
    if (norm && norm.id && !merged.has(norm.id)) merged.set(norm.id, norm);
  }

  const events = Array.from(merged.values()).sort((a, b) => (b.startTime || "").localeCompare(a.startTime || ""));
  return { ok: true, events, endpoint: basePath };
}

/**
 * Fetches detailed event info (deals/lots) from Shotgun Smartboard API.
 */
export async function fetchShotgunEventDetails(apiKey, organizerId, eventId) {
  const eid = String(eventId || "").trim();
  const orgId = String(organizerId || "").trim() || extractOrganizerIdFromJwt(apiKey);
  const listRes = await fetchShotgunEvents(apiKey, orgId);
  if (!listRes.ok) return { ok: false, error: listRes.error || "Falha ao consultar evento Shotgun." };

  const eventObj = eid
    ? (listRes.events.find(e => e.id === eid) || null)
    : (listRes.events[0] || null);
  if (!eventObj) {
    return { ok: false, error: eid ? `Evento #${eid} não encontrado para o Organizer ${orgId}.` : "Nenhum evento encontrado na conta Shotgun." };
  }

  // Best-effort fetch of Tickets API (when the organizer token grants tickets scope) to backfill real sold counts & buyers
  let orders = [];
  if (orgId && eventObj.id) {
    try {
      const ticketsRes = await shotgunApiCall(
        `/api/shotgun/organizers/${encodeURIComponent(orgId)}/tickets`,
        { query: { event_id: eventObj.id }, apiKey }
      );
      if (ticketsRes?.ok) {
        orders = extractArray(ticketsRes.data);
      }
    } catch (_) {
      // Optional endpoint; ignore silently if not enabled for this token
    }
  }

  return { ok: true, event: eventObj, orders };
}

/**
 * Syncs Shotgun API event data (lots, sales, promoters, buyers) into the active STAGE//OS project.
 */
export async function syncShotgunToProject(project, apiKey, organizerId, eventId, options = {}) {
  if (!project) return { ok: false, error: "Nenhum projeto ativo." };
  const details = await fetchShotgunEventDetails(apiKey, organizerId, eventId);
  if (!details.ok) return details;

  let lots = mergeDeduplicatedLots((details.event?.deals || []).map((d, idx) => ({
    id: d.id ? `SG-${String(d.id)}` : `SG-L${idx + 1}`,
    title: d.title,
    sold: Number(d.sold || 0),
    capacity: Number(d.capacity || 0),
    price: Number(d.price || 0)
  })));

  if (Array.isArray(details.orders) && details.orders.length) {
    lots = backfillLotSalesFromOrders(lots, details.orders);
  }

  const promoters = Array.isArray(details.event?.promoters) ? details.event.promoters : [];
  const ledgerEntries = [];
  const contacts = [];

  for (const ord of details.orders || []) {
    const price = Number(ord.price ?? ord.amount ?? ord.total ?? 0);
    const fee = Number(ord.fee ?? ord.fees ?? 0);
    const net = price - fee;
    const buyerName = [ord.firstName || ord.first_name, ord.lastName || ord.last_name].filter(Boolean).join(" ").trim()
      || ord.fullName || ord.name || ord.email || "Comprador Shotgun";
    const rawDealName = ord.deal?.title || ord.deal_title || ord.ticket_type || "Ingresso Shotgun";
    const { lotTitle, promoterName } = extractLotAndPromoter(rawDealName, ord.promoter || "");
    const orderId = String(ord.orderId || ord.order_id || ord.id || uid("SGO"));
    const date = String(ord.createdAt || ord.created_at || details.event?.startTime || todayLocalYMD()).slice(0, 10);

    if (net > 0) {
      ledgerEntries.push({
        id: `SG-${orderId}`,
        date,
        desc: `Shotgun: ${lotTitle} — ${buyerName}`,
        category: "Bilheteria",
        payer: promoterName || "Shotgun",
        paidBy: promoterName || "Shotgun",
        ref: "Evento",
        valid: String(ord.status || "valid").toLowerCase() !== "refunded",
        splitEvent: 1,
        splitPartner: 0,
        amount: net,
        fee,
        grossAmount: price,
        tags: ["Shotgun", "Bilheteria", ...(promoterName ? [promoterName] : [])]
      });
    }

    if (ord.email || ord.phone || buyerName !== "Comprador Shotgun") {
      contacts.push({
        name: buyerName,
        category: "Outro",
        status: "Confirmado",
        email: String(ord.email || "").trim(),
        phone: String(ord.phone || "").trim(),
        rating: 5,
        tags: ["Shotgun", lotTitle].filter(Boolean),
        notes: `Importado via Shotgun (${details.event?.name || eventId}) • Pedido ${orderId}`
      });
    }
  }

  if (!ledgerEntries.length && lots.length) {
    for (const l of lots) {
      const total = l.sold * l.price;
      if (total > 0) {
        ledgerEntries.push({
          id: `SG-LOT-${l.id}`,
          date: details.event?.startTime || todayLocalYMD(),
          desc: `Shotgun Bilheteria — ${l.title} (${l.sold}x)`,
          category: "Bilheteria",
          payer: "Shotgun",
          paidBy: "Shotgun",
          ref: "Evento",
          valid: true,
          splitEvent: 1,
          splitPartner: 0,
          amount: total,
          tags: ["Shotgun", "Bilheteria"]
        });
      }
    }
  }

  const summary = applyShotgunImportToProject(project, { lots, promoters, ledgerEntries, contacts }, options);
  return {
    ok: true,
    event: details.event,
    summary,
    salesHint: contacts.length === 0
      ? "A API devolve lotes, vendidos e capacidade; vendas nominais vêm da lista de ingressos (CSV/XLSX) em Financeiro → Importar Shotgun."
      : ""
  };
}

function bufferToBase64(contentOrBuffer) {
  if (typeof contentOrBuffer === "string") {
    return btoa(unescape(encodeURIComponent(contentOrBuffer)));
  }
  const bytes = new Uint8Array(contentOrBuffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/**
 * Lê CSV/TSV/XLSX de verdade — tanto no Electron Desktop quanto no modo Web
 * (via rota /api/spreadsheet/parse do servidor Node).
 */
export async function parseShotgunSpreadsheetFile(fileName = "shotgun.csv", contentOrBuffer = "") {
  const name = String(fileName || "").toLowerCase();
  const isXlsx = /\.xlsx?$/.test(name);
  if (isXlsx) {
    try {
      const dataBase64 = bufferToBase64(contentOrBuffer);
      let res = null;
      if (typeof window !== "undefined" && window.electronAPI?.parseSpreadsheet) {
        res = await window.electronAPI.parseSpreadsheet({ name, dataBase64 });
      } else if (typeof window !== "undefined" && /^https?:$/i.test(window.location?.protocol || "")) {
        const httpRes = await fetch("/api/spreadsheet/parse", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ name, dataBase64 })
        });
        res = await httpRes.json().catch(() => null);
      } else {
        return {
          ok: false,
          error: "Formato XLSX requer o servidor web ou app Desktop (ou exporte como CSV).",
          lots: [], promoters: [], ledgerEntries: [], contacts: []
        };
      }
      if (!res?.ok) {
        return { ok: false, error: res?.reason || "Não foi possível ler o arquivo XLSX.", lots: [], promoters: [], ledgerEntries: [], contacts: [] };
      }
      return parseShotgunSpreadsheet(fileName, res.rows || []);
    } catch (err) {
      return { ok: false, error: `Erro ao ler XLSX: ${err?.message || err}`, lots: [], promoters: [], ledgerEntries: [], contacts: [] };
    }
  }
  return parseShotgunSpreadsheet(fileName, contentOrBuffer);
}

// ==================== SHOTGUN SPREADSHEET PARSER (CSV / TSV / XLSX) ====================
function parseLocalizedNum(raw) {
  if (typeof raw === "number") return isFinite(raw) ? raw : 0;
  let s = String(raw ?? "").trim().replace(/[R$€£\s]/g, "");
  if (!s) return 0;
  const lc = s.lastIndexOf(",");
  const ld = s.lastIndexOf(".");
  if (lc > ld) s = s.replace(/\./g, "").replace(",", ".");
  else if (ld > lc && lc !== -1) s = s.replace(/,/g, "");
  else if (lc !== -1) s = s.replace(",", ".");
  const n = parseFloat(s.replace(/[^0-9.-]/g, ""));
  return isNaN(n) ? 0 : n;
}

function parseCsvRows(rawText) {
  const text = String(rawText || "").replace(/^\uFEFF/, "");
  const first = text.split(/\r?\n/).find(l => l.trim()) || "";
  const counts = { "\t": 0, ";": 0, ",": 0 };
  let inQ = false;
  for (const ch of first) {
    if (ch === '"') inQ = !inQ;
    else if (!inQ && counts[ch] !== undefined) counts[ch]++;
  }
  const delim = counts["\t"] > 0 && counts["\t"] >= counts[";"] && counts["\t"] >= counts[","]
    ? "\t"
    : (counts[";"] >= counts[","] && counts[";"] > 0 ? ";" : ",");

  const rows = [];
  let row = [], cell = "";
  inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else inQ = false;
      } else cell += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === delim) { row.push(cell.trim()); cell = ""; }
    else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = []; cell = "";
    } else cell += ch;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function normHdr(h) {
  return String(h || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const SG_ALIASES = {
  deal: ["deal title", "deal name", "deal", "ticket type", "ticket name", "lote", "tipo ingresso", "tipo de ingresso", "ingresso", "tier", "tariff", "tarifa"],
  orderId: ["order id", "order number", "order", "pedido", "id pedido", "ticket id", "barcode", "qr code"],
  qty: ["qty", "quantity", "quantidade", "qtd", "tickets count", "ticket count", "sold", "vendidos"],
  firstName: ["first name", "firstname", "nome", "primeiro nome"],
  lastName: ["last name", "lastname", "sobrenome", "apelido"],
  fullName: ["full name", "fullname", "buyer", "buyer name", "comprador", "nome completo", "guest", "guest name", "holder", "name"],
  email: ["email", "e mail", "buyer email", "mail", "customer email"],
  phone: ["phone", "phone number", "telefone", "celular", "whatsapp", "mobile"],
  price: ["price", "unit price", "amount", "gross", "gross amount", "valor", "preco", "total", "paid", "valor bruto"],
  fee: ["fee", "fees", "taxa", "taxas", "shotgun fee", "service fee"],
  net: ["net", "net amount", "liquido", "valor liquido"],
  status: ["status", "state", "situacao", "ticket status", "order status"],
  promoter: ["promoter", "promoter name", "promotora", "comissario", "utm", "utm source", "utm campaign", "affiliate", "tracking", "tracking code", "channel", "codigo", "cupom", "coupon", "promo code", "referral"],
  date: ["order date", "created at", "purchase date", "date", "data", "scan date", "check in"]
};

// Columns that must NEVER hijack the `deal` (lot) column during fuzzy substring matching
const DEAL_FORBIDDEN_TOKENS = /\b(id|barcode|qr|code|promoter|utm|affiliate|tracking|cupom|coupon|referral|email|phone|price|fee|net|date|status|qty|quantity|count|scan|check)\b/;

function resolveColumnMap(headers) {
  const colMap = {};
  const usedIdx = new Set();

  // Pass 1: exact normalized header match (highest precision)
  for (const [field, aliases] of Object.entries(SG_ALIASES)) {
    for (const alias of aliases) {
      const idx = headers.findIndex((h, i) => !usedIdx.has(i) && h === alias);
      if (idx !== -1) {
        colMap[field] = idx;
        usedIdx.add(idx);
        break;
      }
    }
  }

  // Pass 2: safe contains match for remaining unmapped fields
  for (const [field, aliases] of Object.entries(SG_ALIASES)) {
    if (colMap[field] !== undefined) continue;
    for (let idx = 0; idx < headers.length; idx++) {
      if (usedIdx.has(idx)) continue;
      const h = headers[idx];
      if (!h) continue;
      if (field === "deal" && DEAL_FORBIDDEN_TOKENS.test(h)) continue;
      if (aliases.some(a => a.length >= 4 && h.includes(a))) {
        colMap[field] = idx;
        usedIdx.add(idx);
        break;
      }
    }
  }

  return colMap;
}

export function parseShotgunSpreadsheet(fileName = "shotgun.csv", contentOrBuffer = "") {
  const rows = Array.isArray(contentOrBuffer)
    ? contentOrBuffer.map(r => (Array.isArray(r) ? r.map(c => String(c ?? "")) : []))
    : parseCsvRows(typeof contentOrBuffer === "string"
        ? contentOrBuffer
        : new TextDecoder("utf-8").decode(new Uint8Array(contentOrBuffer)));
  if (rows.length < 2) {
    return { ok: false, error: "Planilha Shotgun vazia ou sem linhas de dados.", lots: [], promoters: [], ledgerEntries: [], contacts: [] };
  }

  const headers = rows[0].map(normHdr);
  const colMap = resolveColumnMap(headers);

  const get = (line, field) => (colMap[field] !== undefined ? String(line[colMap[field]] || "").trim() : "");
  const rawLotRows = [];
  const promoterAgg = new Map();
  const ledgerEntries = [];
  const contacts = [];
  const seenContactKeys = new Set();

  for (let i = 1; i < rows.length; i++) {
    const line = rows[i];
    if (!line || !line.some(c => String(c || "").trim())) continue;

    const rawDeal = get(line, "deal") || "Ingresso Shotgun";
    const explicitPromoter = get(line, "promoter");
    const { lotTitle, promoterName } = extractLotAndPromoter(rawDeal, explicitPromoter);

    const orderId = get(line, "orderId") || `SG${i}`;
    const qtyRaw = get(line, "qty") ? Math.round(parseLocalizedNum(get(line, "qty"))) : 1;
    const qty = qtyRaw > 0 ? qtyRaw : 1;

    const fullName = get(line, "fullName")
      || [get(line, "firstName"), get(line, "lastName")].filter(Boolean).join(" ").trim();
    const email = get(line, "email");
    const phone = get(line, "phone");
    const price = parseLocalizedNum(get(line, "price"));
    const fee = parseLocalizedNum(get(line, "fee"));
    const netRaw = get(line, "net") ? parseLocalizedNum(get(line, "net")) : (price - fee);
    const status = get(line, "status") || "valid";
    const rawDate = get(line, "date");
    const brDate = rawDate.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    const isoDate = brDate ? `${brDate[3]}-${brDate[2]}-${brDate[1]}` : (rawDate.slice(0, 10) || todayLocalYMD());
    const isCanceled = /refund|cancel|estorn|invalid|void|chargeback/i.test(status);

    if (!isCanceled) {
      const rowRevenue = price > 0 ? price : Math.max(0, netRaw);
      const unitPrice = qty > 1 && rowRevenue > 0 ? (rowRevenue / qty) : rowRevenue;
      rawLotRows.push({
        title: lotTitle,
        sold: qty,
        price: unitPrice,
        revenue: rowRevenue,
        promoterName
      });

      if (promoterName) {
        const pKey = normalizeLotKey(promoterName);
        const pCur = promoterAgg.get(pKey) || { name: promoterName, sold: 0, revenue: 0 };
        pCur.sold += qty;
        pCur.revenue += rowRevenue;
        promoterAgg.set(pKey, pCur);
      }
    }

    if (price !== 0 || netRaw !== 0) {
      ledgerEntries.push({
        id: `SG-${orderId}-${i}`,
        date: isoDate,
        desc: `Shotgun: ${lotTitle}${fullName ? ` — ${fullName}` : ""}`,
        category: "Bilheteria",
        payer: promoterName || "Shotgun",
        paidBy: promoterName || "Shotgun",
        ref: "Evento",
        valid: !isCanceled,
        splitEvent: 1,
        splitPartner: 0,
        amount: netRaw,
        grossAmount: price,
        fee,
        tags: ["Shotgun", "Bilheteria", ...(promoterName ? [promoterName] : [])]
      });
    }

    if (fullName || email || phone) {
      const cKey = (email || normalizePhoneDigits(phone) || fullName).toLowerCase();
      if (!seenContactKeys.has(cKey)) {
        seenContactKeys.add(cKey);
        contacts.push({
          name: fullName || email.split("@")[0] || phone,
          category: "Outro",
          status: isCanceled ? "Inativo" : "Confirmado",
          email,
          phone,
          rating: 5,
          tags: ["Shotgun", lotTitle, ...(promoterName ? [promoterName] : [])].filter(Boolean),
          notes: `Importado de ${fileName} • Lote: ${lotTitle}${promoterName ? ` • Promoter: ${promoterName}` : ""} • Pedido: ${orderId}`
        });
      }
    }
  }

  const lots = mergeDeduplicatedLots(rawLotRows).map((l, idx) => ({
    ...l,
    id: `SG-L${idx + 1}`
  }));

  const promoters = Array.from(promoterAgg.values()).map(p => ({
    name: p.name,
    sold: p.sold,
    revenue: Math.round(p.revenue * 100) / 100,
    ticketValue: p.sold > 0 ? Math.round((p.revenue / p.sold) * 100) / 100 : 0
  }));

  return {
    ok: true,
    formatLabel: `Shotgun (${fileName})`,
    rowsCount: rows.length - 1,
    lots,
    promoters,
    ledgerEntries,
    contacts
  };
}

/**
 * Ensures every lot in `project.finance.lots` has a guaranteed unique non-empty string `id`
 * and finite numeric fields so edit/delete controls always match reliably.
 */
export function normalizeFinanceLots(rawLots = []) {
  if (!Array.isArray(rawLots)) return [];
  const seenIds = new Set();
  return rawLots
    .filter((l) => l && typeof l === "object")
    .map((l, idx) => {
      let id = String(l.id ?? "").trim();
      if (!id || seenIds.has(id)) {
        id = uid(`L${idx + 1}-`);
      }
      seenIds.add(id);
      return {
        ...l,
        id,
        title: String(l.title || l.name || `Lote ${idx + 1}`).trim(),
        sold: Math.max(0, Math.round(Number(l.sold) || 0)),
        capacity: Math.max(0, Math.round(Number(l.capacity) || 0)),
        price: Math.max(0, Number(l.price) || 0)
      };
    });
}

/**
 * Ensures every promoter in `project.finance.promoters` has a unique string `id`
 * and normalized `{ active, name, utm, rate, tickets, gross }` fields (migrating legacy
 * `{ sold, ticketValue, commissionPct }` records automatically).
 */
export function normalizeFinancePromoters(rawPromoters = []) {
  if (!Array.isArray(rawPromoters)) return [];
  const seenIds = new Set();
  return rawPromoters
    .filter((p) => p && typeof p === "object")
    .map((p, idx) => {
      let id = String(p.id ?? "").trim();
      if (!id || seenIds.has(id)) {
        id = uid(`PR${idx + 1}-`);
      }
      seenIds.add(id);
      const name = String(p.name || `Promoter ${idx + 1}`).trim();
      const tickets = Math.max(0, Math.round(Number(p.tickets ?? p.sold ?? 0) || 0));
      const legacyGross = tickets * Math.max(0, Number(p.ticketValue) || 0);
      const gross = Math.max(0, Number(p.gross ?? p.revenue ?? legacyGross) || 0);
      const rate = Math.max(0, Number(p.rate ?? p.commissionPct ?? 10) || 0);
      return {
        ...p,
        id,
        active: p.active !== false,
        name,
        utm: String(p.utm || name.toLowerCase().replace(/\s+/g, "-")).trim(),
        rate,
        tickets,
        gross: Math.round(gross * 100) / 100
      };
    });
}

export function applyShotgunImportToProject(
  project,
  { lots = [], promoters = [], ledgerEntries = [], contacts = [] } = {},
  { replaceExistingLots = false } = {}
) {
  if (!project.finance) project.finance = { deductPromoters: false, ledger: [], lots: [], promoters: [], workbooks: [] };
  project.finance.lots = normalizeFinanceLots(project.finance.lots);
  project.finance.promoters = normalizeFinancePromoters(project.finance.promoters);
  if (!Array.isArray(project.finance.ledger)) project.finance.ledger = [];
  if (!Array.isArray(project.crm)) project.crm = [];

  let lotsAdded = 0, lotsUpdated = 0, promotersAdded = 0, promotersUpdated = 0, salesAdded = 0, crmAdded = 0, crmUpdated = 0;

  // Deduplicate incoming lots first before merging into project.finance.lots
  const cleanIncomingLots = mergeDeduplicatedLots(lots);

  if (replaceExistingLots && cleanIncomingLots.length) {
    project.finance.lots = [];
  }

  const usedLotIds = new Set(project.finance.lots.map((x) => String(x.id)));

  for (const l of cleanIncomingLots) {
    const incomingKey = normalizeLotKey(l.title);
    const existing = project.finance.lots.find((x) =>
      (l.id && String(x.id) === String(l.id)) ||
      (incomingKey && normalizeLotKey(x.title) === incomingKey)
    );
    if (existing) {
      existing.title = l.title || existing.title;
      // Only overwrite sold with a positive value or when existing was 0
      if (l.sold > 0 || !existing.sold) existing.sold = l.sold;
      if (l.price > 0) existing.price = l.price;
      if (l.capacity) existing.capacity = Math.max(l.capacity, existing.sold || 0);
      lotsUpdated++;
    } else {
      let newId = String(l.id || "").trim();
      if (!newId || usedLotIds.has(newId)) newId = uid("L");
      usedLotIds.add(newId);
      project.finance.lots.push({
        id: newId,
        title: l.title,
        sold: l.sold,
        price: l.price,
        capacity: l.capacity || 0
      });
      lotsAdded++;
    }
  }

  // Merge detected promoters cleanly into project.finance.promoters (matching finance.js schema)
  for (const p of promoters || []) {
    if (!p?.name) continue;
    const pKey = normalizeLotKey(p.name);
    const sold = Math.max(0, Math.round(Number(p.tickets ?? p.sold ?? 0) || 0));
    const gross = Math.max(0, Number(p.gross ?? p.revenue ?? (sold * (Number(p.ticketValue) || 0))) || 0);
    const existing = project.finance.promoters.find((x) => normalizeLotKey(x.name) === pKey);
    if (existing) {
      if (sold > 0) existing.tickets = sold;
      if (gross > 0) existing.gross = Math.round(gross * 100) / 100;
      promotersUpdated++;
    } else {
      project.finance.promoters.push({
        id: uid("PR"),
        active: true,
        name: p.name,
        utm: String(p.name).toLowerCase().replace(/\s+/g, "-"),
        rate: 10,
        tickets: sold,
        gross: Math.round(gross * 100) / 100
      });
      promotersAdded++;
    }
  }

  const wb = (project.finance.workbooks || []).find(w => w.id === project.finance.activeWorkbookId) || project.finance.workbooks?.[0];
  let sgSheet = wb?.sheets?.find(s => String(s.name || "").toLowerCase() === "shotgun vendas");
  if (wb && !sgSheet && ledgerEntries.length) {
    sgSheet = { id: uid("sh-sg-"), name: "Shotgun Vendas", rows: [] };
    wb.sheets.push(sgSheet);
  }
  const existingIds = new Set(project.finance.ledger.map(r => r.id));
  if (sgSheet) sgSheet.rows.forEach(r => existingIds.add(r.id));

  for (const entry of ledgerEntries) {
    if (existingIds.has(entry.id)) continue;
    existingIds.add(entry.id);
    if (sgSheet) sgSheet.rows.push(entry);
    project.finance.ledger.push(entry);
    salesAdded++;
  }

  for (const c of contacts) {
    const cEmail = String(c.email || "").trim().toLowerCase();
    const cPhone = normalizePhoneDigits(c.phone);
    const match = project.crm.find(ex => {
      const exEmail = String(ex.email || "").trim().toLowerCase();
      const exPhone = normalizePhoneDigits(ex.phone || ex.socials?.whatsapp);
      return (cEmail && exEmail && cEmail === exEmail) || (cPhone.length >= 8 && exPhone.length >= 8 && cPhone === exPhone);
    });
    if (match) {
      if (c.phone && !match.phone) match.phone = c.phone;
      if (c.email && !match.email) match.email = c.email;
      match.tags = [...new Set([...(match.tags || []), ...(c.tags || [])])];
      crmUpdated++;
    } else {
      project.crm.unshift({
        id: uid("C"),
        name: c.name,
        company: "",
        category: c.category || "Outro",
        status: c.status || "Confirmado",
        rating: c.rating || 5,
        email: c.email || "",
        phone: c.phone || "",
        tags: c.tags || ["Shotgun"],
        notes: c.notes || "",
        socials: { whatsapp: c.phone || "", instagram: "", linkedin: "", tiktok: "", twitter: "", youtube: "", spotify: "", website: "" },
        links: []
      });
      crmAdded++;
    }
  }

  return { lotsAdded, lotsUpdated, promotersAdded, promotersUpdated, salesAdded, crmAdded, crmUpdated };
}
