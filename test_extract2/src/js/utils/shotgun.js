/**
 * STAGE//OS Shotgun Smartboard Integration (API + Spreadsheet Importer)
 * - Uses electronAPI.shotgunRequest (main-process HTTPS proxy, zero CORS)
 *   with graceful fetch fallback in browser contexts.
 * - Imports Events, Deals/Lots, Orders/Sales, and Buyers/Guests into
 *   project.finance.lots, project.finance.ledger (+ "Shotgun Vendas" sheet),
 *   and project.crm (deduplicated by email/phone).
 */
import { uid, todayLocalYMD } from "./helpers.js";

async function shotgunApiCall(path, { method = "GET", query = {}, apiKey = "" } = {}) {
  const key = String(apiKey || "").trim();
  if (!key) return { ok: false, status: 401, data: null, error: "Chave de API Shotgun não configurada." };

  if (typeof window !== "undefined" && window.electronAPI?.shotgunRequest) {
    return window.electronAPI.shotgunRequest({ path, method, query, apiKey: key });
  }

  try {
    const url = new URL(path, "https://smartboard-api.shotgun.live");
    for (const [k, v] of Object.entries(query || {})) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    }
    if (!url.searchParams.has("key")) url.searchParams.set("key", key);
    const res = await fetch(url.toString(), {
      method,
      headers: { Accept: "application/json", Authorization: `Bearer ${key}` }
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

function normalizeShotgunEvent(ev) {
  if (!ev || typeof ev !== "object") return null;
  const deals = Array.isArray(ev.deals) ? ev.deals : (Array.isArray(ev.tickets) ? ev.tickets : []);
  const sold = deals.reduce((a, d) => a + Number(d.sold ?? d.sold_count ?? d.quantity_sold ?? 0), 0) || Number(ev.sold_count ?? ev.tickets_sold ?? 0);
  const capacity = deals.reduce((a, d) => a + Number(d.quantity ?? d.capacity ?? d.stock ?? 0), 0) || Number(ev.capacity ?? 0);
  return {
    id: String(ev.id ?? ev.event_id ?? ""),
    name: String(ev.name || ev.title || "Evento Shotgun"),
    startTime: String(ev.startTime || ev.start_time || ev.date || "").slice(0, 10),
    endTime: String(ev.endTime || ev.end_time || "").slice(0, 10),
    venue: String(ev.geolocation?.venue || ev.venue?.name || ev.venue || ev.city || ""),
    sold,
    capacity,
    deals: deals.map(d => ({
      id: String(d.id ?? uid("SG-L")),
      title: String(d.title || d.name || "Lote Shotgun"),
      price: Number(d.price ?? d.unit_price ?? 0) / (Number(d.price) > 10000 ? 100 : 1),
      sold: Number(d.sold ?? d.sold_count ?? d.quantity_sold ?? 0),
      capacity: Number(d.quantity ?? d.capacity ?? d.stock ?? 0)
    }))
  };
}

/**
 * Lists events from Shotgun Smartboard API for the given organizerId.
 */
export async function fetchShotgunEvents(apiKey, organizerId) {
  const orgId = String(organizerId || "").trim();
  const candidates = orgId
    ? [
        { path: `/api/v2/organizers/${encodeURIComponent(orgId)}/events`, query: {} },
        { path: `/organizers/${encodeURIComponent(orgId)}/events`, query: {} },
        { path: `/events`, query: { organizer_id: orgId } }
      ]
    : [{ path: `/events`, query: {} }];

  let lastErr = "Não foi possível consultar eventos na Shotgun.";
  for (const c of candidates) {
    const res = await shotgunApiCall(c.path, { query: c.query, apiKey });
    if (res.ok && res.data) {
      const list = extractArray(res.data).map(normalizeShotgunEvent).filter(Boolean);
      return { ok: true, events: list, endpoint: c.path };
    }
    if (res.error) lastErr = `${res.error} (${c.path})`;
  }
  return { ok: false, events: [], error: lastErr };
}

/**
 * Fetches detailed event info (deals/lots + orders/guests) from Shotgun Smartboard API.
 */
export async function fetchShotgunEventDetails(apiKey, organizerId, eventId) {
  const orgId = String(organizerId || "").trim();
  const eid = String(eventId || "").trim();
  if (!eid) return { ok: false, error: "Informe o ID do evento Shotgun." };

  const evPaths = orgId
    ? [`/api/v2/organizers/${encodeURIComponent(orgId)}/events/${encodeURIComponent(eid)}`, `/events/${encodeURIComponent(eid)}`]
    : [`/events/${encodeURIComponent(eid)}`];

  let eventObj = null;
  let lastErr = "";
  for (const p of evPaths) {
    const res = await shotgunApiCall(p, { apiKey });
    if (res.ok && res.data) {
      eventObj = normalizeShotgunEvent(res.data.data || res.data);
      break;
    }
    lastErr = res.error || lastErr;
  }

  // Try fetching tickets / orders list if available
  const orderPaths = orgId
    ? [
        `/api/v2/organizers/${encodeURIComponent(orgId)}/events/${encodeURIComponent(eid)}/tickets`,
        `/api/v2/organizers/${encodeURIComponent(orgId)}/events/${encodeURIComponent(eid)}/orders`,
        `/events/${encodeURIComponent(eid)}/tickets`
      ]
    : [`/events/${encodeURIComponent(eid)}/tickets`];

  let orders = [];
  for (const p of orderPaths) {
    const res = await shotgunApiCall(p, { apiKey });
    if (res.ok && res.data) {
      orders = extractArray(res.data);
      if (orders.length) break;
    }
  }

  if (!eventObj && !orders.length) {
    return { ok: false, error: lastErr || "Não foi possível carregar detalhes do evento Shotgun." };
  }

  return { ok: true, event: eventObj, orders };
}

/**
 * Syncs Shotgun API event data (lots, sales, buyers) into the active STAGE//OS project.
 */
export async function syncShotgunToProject(project, apiKey, organizerId, eventId) {
  if (!project) return { ok: false, error: "Nenhum projeto ativo." };
  const details = await fetchShotgunEventDetails(apiKey, organizerId, eventId);
  if (!details.ok) return details;

  const lots = (details.event?.deals || []).map(d => ({
    id: `SG-${d.id}`,
    title: d.title,
    sold: Number(d.sold || 0),
    capacity: Number(d.capacity || 0),
    price: Number(d.price || 0)
  }));

  const ledgerEntries = [];
  const contacts = [];

  for (const ord of details.orders || []) {
    const price = Number(ord.price ?? ord.amount ?? ord.total ?? 0);
    const fee = Number(ord.fee ?? ord.fees ?? 0);
    const net = price - fee;
    const buyerName = [ord.firstName || ord.first_name, ord.lastName || ord.last_name].filter(Boolean).join(" ").trim()
      || ord.fullName || ord.name || ord.email || "Comprador Shotgun";
    const dealName = ord.deal?.title || ord.deal_title || ord.ticket_type || "Ingresso Shotgun";
    const orderId = String(ord.orderId || ord.order_id || ord.id || uid("SGO"));
    const date = String(ord.createdAt || ord.created_at || details.event?.startTime || todayLocalYMD()).slice(0, 10);

    if (net > 0) {
      ledgerEntries.push({
        id: `SG-${orderId}`,
        date,
        desc: `Shotgun: ${dealName} — ${buyerName}`,
        category: "Bilheteria",
        payer: ord.promoter || "Shotgun",
        paidBy: ord.promoter || "Shotgun",
        ref: "Evento",
        valid: String(ord.status || "valid").toLowerCase() !== "refunded",
        splitEvent: 1,
        splitPartner: 0,
        amount: net,
        fee,
        grossAmount: price,
        tags: ["Shotgun", "Bilheteria"]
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
        tags: ["Shotgun", dealName].filter(Boolean),
        notes: `Importado via Shotgun (${details.event?.name || eventId}) • Pedido ${orderId}`
      });
    }
  }

  // If API returned deals with sales but no granular orders, create summary lot income entries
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

  const summary = applyShotgunImportToProject(project, { lots, ledgerEntries, contacts });
  return { ok: true, event: details.event, summary };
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
  deal: ["deal", "deal title", "ticket", "ticket type", "lote", "tipo ingresso", "ingresso", "tier"],
  orderId: ["order id", "order", "pedido", "id pedido", "ticket id", "barcode"],
  firstName: ["first name", "firstname", "nome", "primeiro nome"],
  lastName: ["last name", "lastname", "sobrenome", "apelido"],
  fullName: ["full name", "fullname", "buyer", "comprador", "nome completo", "name", "guest"],
  email: ["email", "e mail", "buyer email", "mail"],
  phone: ["phone", "phone number", "telefone", "celular", "whatsapp", "mobile"],
  price: ["price", "amount", "gross", "valor", "preco", "total", "paid", "valor bruto"],
  fee: ["fee", "fees", "taxa", "taxas", "shotgun fee", "service fee"],
  net: ["net", "net amount", "liquido", "valor liquido"],
  status: ["status", "state", "situacao"],
  promoter: ["promoter", "utm", "affiliate", "tracking", "codigo", "cupom"],
  date: ["order date", "created at", "date", "data", "purchase date", "scan date", "check in"]
};

/**
 * Parses a Shotgun exported spreadsheet (CSV/TSV text) into structured
 * lots, ledgerEntries, and CRM contacts.
 */
export function parseShotgunSpreadsheet(fileName = "shotgun.csv", contentOrBuffer = "") {
  const text = typeof contentOrBuffer === "string"
    ? contentOrBuffer
    : new TextDecoder("utf-8").decode(new Uint8Array(contentOrBuffer));

  const rows = parseCsvRows(text);
  if (rows.length < 2) {
    return { ok: false, error: "Planilha Shotgun vazia ou sem linhas de dados.", lots: [], ledgerEntries: [], contacts: [] };
  }

  const headers = rows[0].map(normHdr);
  const colMap = {};
  headers.forEach((h, idx) => {
    for (const [field, aliases] of Object.entries(SG_ALIASES)) {
      if (colMap[field] !== undefined) continue;
      if (aliases.includes(h) || aliases.some(a => a.length >= 4 && h.includes(a))) {
        colMap[field] = idx;
      }
    }
  });

  const get = (line, field) => (colMap[field] !== undefined ? String(line[colMap[field]] || "").trim() : "");
  const lotAgg = new Map(); // dealName -> { title, sold, totalPrice }
  const ledgerEntries = [];
  const contacts = [];
  const seenContactKeys = new Set();

  for (let i = 1; i < rows.length; i++) {
    const line = rows[i];
    const deal = get(line, "deal") || "Ingresso Shotgun";
    const orderId = get(line, "orderId") || `SG${i}`;
    const fullName = get(line, "fullName")
      || [get(line, "firstName"), get(line, "lastName")].filter(Boolean).join(" ").trim();
    const email = get(line, "email");
    const phone = get(line, "phone");
    const price = parseLocalizedNum(get(line, "price"));
    const fee = parseLocalizedNum(get(line, "fee"));
    const netRaw = get(line, "net") ? parseLocalizedNum(get(line, "net")) : (price - fee);
    const status = get(line, "status") || "valid";
    const promoter = get(line, "promoter");
    const rawDate = get(line, "date");
    const brDate = rawDate.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    const isoDate = brDate ? `${brDate[3]}-${brDate[2]}-${brDate[1]}` : (rawDate.slice(0, 10) || todayLocalYMD());
    const isCanceled = /refund|cancel|estorn|invalid/i.test(status);

    // Aggregate Lot
    if (!isCanceled) {
      const cur = lotAgg.get(deal) || { title: deal, sold: 0, revenue: 0 };
      cur.sold += 1;
      cur.revenue += price > 0 ? price : Math.max(0, netRaw);
      lotAgg.set(deal, cur);
    }

    // Financial Ledger entry
    if (price !== 0 || netRaw !== 0) {
      ledgerEntries.push({
        id: `SG-${orderId}-${i}`,
        date: isoDate,
        desc: `Shotgun: ${deal}${fullName ? ` — ${fullName}` : ""}`,
        category: "Bilheteria",
        payer: promoter || "Shotgun",
        paidBy: promoter || "Shotgun",
        ref: "Evento",
        valid: !isCanceled,
        splitEvent: 1,
        splitPartner: 0,
        amount: netRaw,
        grossAmount: price,
        fee,
        tags: ["Shotgun", "Bilheteria", ...(promoter ? [promoter] : [])]
      });
    }

    // CRM Contact (deduped inside import)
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
          tags: ["Shotgun", deal].filter(Boolean),
          notes: `Importado de ${fileName} • Lote: ${deal} • Pedido: ${orderId}`
        });
      }
    }
  }

  const lots = Array.from(lotAgg.values()).map((l, idx) => ({
    id: `SG-L${idx + 1}`,
    title: l.title,
    sold: l.sold,
    price: l.sold > 0 ? Math.round((l.revenue / l.sold) * 100) / 100 : 0
  }));

  return {
    ok: true,
    formatLabel: `Shotgun (${fileName})`,
    rowsCount: rows.length - 1,
    lots,
    ledgerEntries,
    contacts
  };
}

/**
 * Merges parsed Shotgun lots, sales, and contacts into a STAGE//OS project without duplicating.
 */
export function applyShotgunImportToProject(project, { lots = [], ledgerEntries = [], contacts = [] } = {}) {
  if (!project.finance) project.finance = { deductPromoters: false, ledger: [], lots: [], promoters: [], workbooks: [] };
  if (!Array.isArray(project.finance.lots)) project.finance.lots = [];
  if (!Array.isArray(project.finance.ledger)) project.finance.ledger = [];
  if (!Array.isArray(project.crm)) project.crm = [];

  let lotsAdded = 0, lotsUpdated = 0, salesAdded = 0, crmAdded = 0, crmUpdated = 0;

  // 1. Lots
  for (const l of lots) {
    const existing = project.finance.lots.find(x => x.id === l.id || String(x.title || "").toLowerCase() === String(l.title || "").toLowerCase());
    if (existing) {
      existing.sold = l.sold;
      if (l.price > 0) existing.price = l.price;
      if (l.capacity) existing.capacity = l.capacity;
      lotsUpdated++;
    } else {
      project.finance.lots.push({ id: l.id || uid("L"), title: l.title, sold: l.sold, price: l.price, capacity: l.capacity || 0 });
      lotsAdded++;
    }
  }

  // 2. Sales -> dedicated "Shotgun Vendas" sheet + ledger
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

  // 3. CRM Contacts (deduplicate by email or phone digits)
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

  return { lotsAdded, lotsUpdated, salesAdded, crmAdded, crmUpdated };
}
