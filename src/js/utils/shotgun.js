/**
 * STAGE//OS Shotgun Smartboard Integration (API + Spreadsheet Importer)
 * - Uses /api/shotgun/organizers/:organizerId/events (upcoming + ?past_events=true)
 * - Uses electronAPI.shotgunRequest (main-process HTTPS proxy, zero CORS)
 *   with graceful fetch fallback in browser contexts.
 * - Imports Events, Deals/Lots, Orders/Sales, and Buyers/Guests into
 *   project.finance.lots, project.finance.ledger (+ "Shotgun Vendas" sheet),
 *   and project.crm (deduplicated by email/phone).
 */
import { uid, todayLocalYMD } from "./helpers.js";

const SHOTGUN_BASE_URL = "https://smartboard-api.shotgun.live";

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

function normalizeShotgunEvent(ev) {
  if (!ev || typeof ev !== "object") return null;
  const deals = Array.isArray(ev.deals) ? ev.deals : (Array.isArray(ev.tickets) ? ev.tickets : []);
  const sold = deals.reduce((a, d) => a + Number(d.sold ?? d.sold_count ?? d.quantity_sold ?? 0), 0)
    || Number(ev.sold_count ?? ev.tickets_sold ?? 0);
  const capacity = deals.reduce((a, d) => a + Number(d.quantity ?? d.capacity ?? d.stock ?? 0), 0)
    || Number(ev.capacity ?? 0);
  return {
    id: String(ev.id ?? ev.event_id ?? ""),
    name: String(ev.name || ev.title || "Evento Shotgun"),
    startTime: String(ev.startTime || ev.start_time || ev.date || "").slice(0, 10),
    endTime: String(ev.endTime || ev.end_time || "").slice(0, 10),
    venue: String(ev.geolocation?.venue || ev.geolocation?.city || ev.venue?.name || ev.venue || ev.city || ""),
    sold,
    capacity,
    leftTicketsCount: Number(ev.leftTicketsCount ?? 0),
    deals: deals.map(d => ({
      id: String(d.product_id ?? d.id ?? uid("SG-L")),
      title: String(d.name || d.title || "Lote Shotgun"),
      price: Number(d.price ?? d.unit_price ?? 0),
      sold: Number(d.sold ?? d.sold_count ?? d.quantity_sold ?? 0),
      capacity: Number(d.quantity ?? d.capacity ?? d.stock ?? 0)
    }))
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
  const listRes = await fetchShotgunEvents(apiKey, organizerId);
  if (!listRes.ok) return { ok: false, error: listRes.error || "Falha ao consultar evento Shotgun." };

  const eventObj = eid
    ? (listRes.events.find(e => e.id === eid) || null)
    : (listRes.events[0] || null);
  if (!eventObj) {
    return { ok: false, error: eid ? `Evento #${eid} não encontrado para o Organizer ${organizerId}.` : "Nenhum evento encontrado na conta Shotgun." };
  }

  return { ok: true, event: eventObj, orders: [] };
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
  return {
    ok: true,
    event: details.event,
    summary,
    salesHint: contacts.length === 0
      ? "A API devolve lotes e capacidade; vendas nominais vêm da lista de ingressos (CSV/XLSX) em Financeiro → Importar Shotgun."
      : ""
  };
}

/**
 * Lê CSV/TSV/XLSX de verdade. XLSX é descompactado no processo principal
 * (o navegador não tem zlib) e devolvido como linhas.
 */
export async function parseShotgunSpreadsheetFile(fileName = "shotgun.csv", contentOrBuffer = "") {
  const name = String(fileName || "").toLowerCase();
  const isXlsx = /\.xlsx?$/.test(name);
  if (isXlsx && typeof window !== "undefined" && window.electronAPI?.parseSpreadsheet) {
    try {
      let dataBase64 = "";
      if (typeof contentOrBuffer === "string") {
        dataBase64 = btoa(unescape(encodeURIComponent(contentOrBuffer)));
      } else {
        const bytes = new Uint8Array(contentOrBuffer);
        let binary = "";
        for (let i = 0; i < bytes.length; i += 0x8000) {
          binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        dataBase64 = btoa(binary);
      }
      const res = await window.electronAPI.parseSpreadsheet({ name, dataBase64 });
      if (!res?.ok) {
        return { ok: false, error: res?.reason || "Não foi possível ler o XLSX.", lots: [], ledgerEntries: [], contacts: [] };
      }
      return parseShotgunSpreadsheet(fileName, res.rows || []);
    } catch (err) {
      return { ok: false, error: `Erro ao ler XLSX: ${err?.message || err}`, lots: [], ledgerEntries: [], contacts: [] };
    }
  }
  if (isXlsx) {
    return {
      ok: false,
      error: "XLSX só é lido no app Desktop (ou exporte a lista como CSV).",
      lots: [], ledgerEntries: [], contacts: []
    };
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

export function parseShotgunSpreadsheet(fileName = "shotgun.csv", contentOrBuffer = "") {
  const rows = Array.isArray(contentOrBuffer)
    ? contentOrBuffer.map(r => (Array.isArray(r) ? r.map(c => String(c ?? "")) : []))
    : parseCsvRows(typeof contentOrBuffer === "string"
        ? contentOrBuffer
        : new TextDecoder("utf-8").decode(new Uint8Array(contentOrBuffer)));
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
  const lotAgg = new Map();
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

    if (!isCanceled) {
      const cur = lotAgg.get(deal) || { title: deal, sold: 0, revenue: 0 };
      cur.sold += 1;
      cur.revenue += price > 0 ? price : Math.max(0, netRaw);
      lotAgg.set(deal, cur);
    }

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

export function applyShotgunImportToProject(project, { lots = [], ledgerEntries = [], contacts = [] } = {}) {
  if (!project.finance) project.finance = { deductPromoters: false, ledger: [], lots: [], promoters: [], workbooks: [] };
  if (!Array.isArray(project.finance.lots)) project.finance.lots = [];
  if (!Array.isArray(project.finance.ledger)) project.finance.ledger = [];
  if (!Array.isArray(project.crm)) project.crm = [];

  let lotsAdded = 0, lotsUpdated = 0, salesAdded = 0, crmAdded = 0, crmUpdated = 0;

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

  return { lotsAdded, lotsUpdated, salesAdded, crmAdded, crmUpdated };
}
