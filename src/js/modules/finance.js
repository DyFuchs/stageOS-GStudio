/**
 * STAGE//OS Financial Management Module
 * - Multi-Workbook & Multi-Sheet Spreadsheet Architecture (synced with proj.finance.ledger)
 * - Native CSV / TSV / Excel (.xlsx / .xml) Import & UTF-8 BOM CSV Export
 * - Customizable Top KPI Cards Manager (built-in + category + safe custom formulas)
 * - Simple & Complex Profit Split (Rateio de Lucro)
 * - Reimbursement Tracker per Member/Contact (#reembolso + checkbox + 1-click settle)
 * - Unified Floating Editor Window with Rich Text Observações
 * - Monetary coloring rule: positive -> .c-pos, negative -> .c-neg
 */
import { store, DEFAULT_FINANCE_TOP_CARDS } from "../store.js";
import {
  esc,
  fmtBRL,
  nextSeqId,
  uid,
  todayLocalYMD,
  getSharedUi as getUi,
  htmlToPlainText,
  debounce,
  paginateItems
} from "../utils/helpers.js";
import {
  parseDelimited,
  parseXlsxBuffer as parseXlsxFile
} from "../utils/spreadsheet.js";
import { svgIcon, hasIcon } from "../utils/icons.js";
import { mountRichTextEditor, renderRichHtml } from "../utils/richtext.js";
import { openFloatingWindow, closeFloatingWindow } from "../utils/window-manager.js";
import {
  fetchShotgunEvents,
  syncShotgunToProject,
  parseShotgunSpreadsheetFile,
  applyShotgunImportToProject,
  normalizeFinanceLots,
  normalizeFinancePromoters
} from "../utils/shotgun.js";
import { calculateBreakEvenMetrics } from "../utils/ui-geometry.js";

const DEFAULT_CATEGORIES = [
  "Bilheteria",
  "Patrocínio",
  "Bar / Alimentação",
  "Merchandising",
  "Cachê / Artistas",
  "Técnica / Som & Luz",
  "Local / Estrutura",
  "Marketing / Mídia",
  "Logística / Transporte",
  "Equipe / Staff",
  "Jurídico / Taxas",
  "Outro"
];

const FORMULA_OPTIONS = [
  { id: "income", label: "Entradas (Receitas válidas)", kind: "money" },
  { id: "expense", label: "Saídas (Despesas válidas)", kind: "money" },
  { id: "balance", label: "Saldo Líquido", kind: "money" },
  { id: "tickets", label: "Bilheteria (Soma dos Lotes)", kind: "money" },
  { id: "net_profit", label: "Lucro Líquido", kind: "money" },
  { id: "margin", label: "Margem (%)", kind: "percent" },
  { id: "reimbursements_pending", label: "Reembolsos Pendentes", kind: "money" },
  { id: "partner", label: "Ressarcimento Parceiro", kind: "money" },
  { id: "category_sum", label: "Soma por Categoria específica", kind: "money" },
  { id: "custom", label: "Fórmula Personalizada", kind: "money" }
];

let finTab = "sheets"; // "sheets" | "budgets" | "reimbursements" | "split" | "tickets"
let fSearch = "";
let fCatFilter = "";
let fPhaseFilter = "";
let fTypeFilter = ""; // "" | "in" | "out" | "pending" | "reimb"
let fMonthFilter = "";
let fSortCol = "date"; // "date" | "desc" | "category" | "amount" | "payStatus"
let fSortDir = "desc"; // "asc" | "desc"
let fDonutMode = "expense"; // "expense" | "income"
let fPage = 1;
const FIN_PAGE_SIZE = 60;

function isRowReimbursement(row) {
  if (!row) return false;
  if (Number(row.amount || 0) >= 0) return false;
  if (row.isReimbursement) return true;
  const tags = Array.isArray(row.tags) ? row.tags : [];
  return tags.some(t => /^#?reembols/i.test(String(t || "").trim()));
}

function getRowPayer(row) {
  return String(row?.paidBy || row?.payer || "Equipe").trim() || "Equipe";
}

const DONUT_PALETTE = ["#22c55e", "#38bdf8", "#a855f7", "#f59e0b", "#ec4899", "#ef4444", "#14b8a6", "#6366f1"];

function renderCategoryDonutSvg(rows, mode = "expense") {
  const byCat = new Map();
  let total = 0;
  for (const r of rows || []) {
    if (r.valid === false) continue;
    const ev = Number(r.amount || 0) * (r.splitEvent ?? 1);
    if (mode === "expense" && ev >= 0) continue;
    if (mode === "income" && ev <= 0) continue;
    const val = Math.abs(ev);
    const cat = String(r.category || "Sem categoria").trim();
    byCat.set(cat, (byCat.get(cat) || 0) + val);
    total += val;
  }
  const items = Array.from(byCat.entries()).sort((a, b) => b[1] - a[1]);
  const R = 52, C = 2 * Math.PI * R;
  let offset = 0;

  const slices = items.map(([cat, val], idx) => {
    const frac = total > 0 ? val / total : 0;
    const dash = frac * C;
    const color = DONUT_PALETTE[idx % DONUT_PALETTE.length];
    const seg = `<circle cx="68" cy="68" r="${R}" fill="none" stroke="${color}" stroke-width="15" stroke-dasharray="${dash.toFixed(2)} ${(C - dash).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 68 68)"><title>${esc(cat)}: ${esc(fmtBRL(val))} (${Math.round(frac * 100)}%)</title></circle>`;
    offset += dash;
    return { cat, val, pct: Math.round(frac * 100), color, seg };
  });

  return `
    <div class="card donut-wrap" style="padding:12px 14px;margin-bottom:12px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
        <strong style="font-size:12.5px;">${svgIcon("bar-chart", 13)} Distribuição por Categoria (clique p/ filtrar)</strong>
        <div class="seg-control">
          <button type="button" class="seg-btn ${mode === "expense" ? "active" : ""}" data-donut-mode="expense">Despesas</button>
          <button type="button" class="seg-btn ${mode === "income" ? "active" : ""}" data-donut-mode="income">Receitas</button>
        </div>
      </div>
      ${items.length ? `
        <div style="display:flex;align-items:center;gap:18px;flex-wrap:wrap;">
          <svg width="136" height="136" viewBox="0 0 136 136" style="flex-shrink:0;">
            <circle cx="68" cy="68" r="${R}" fill="none" stroke="var(--border)" stroke-width="15"/>
            ${slices.map(s => s.seg).join("")}
            <text x="68" y="64" text-anchor="middle" fill="var(--muted)" font-size="9.5">${mode === "expense" ? "Saídas" : "Entradas"}</text>
            <text x="68" y="78" text-anchor="middle" fill="${mode === "expense" ? "#ef4444" : "#22c55e"}" font-size="9.5" font-weight="700" font-family="var(--font-mono)">${esc(fmtBRL(mode === "expense" ? -total : total))}</text>
          </svg>
          <div class="donut-legend" style="display:flex;flex-wrap:wrap;gap:6px;flex:1;min-width:180px;">
            ${slices.map(s => `
              <button type="button" class="chip ${fCatFilter === s.cat ? "chip-cyan" : ""}" data-donut-cat="${esc(s.cat)}" style="cursor:pointer;display:inline-flex;align-items:center;gap:5px;font-size:11px;">
                <span style="width:9px;height:9px;border-radius:50%;background:${s.color};display:inline-block;"></span>
                <strong>${esc(s.cat)}</strong>
                <span class="mono ${mode === "expense" ? "c-neg" : "c-pos"}">${s.pct}%</span>
              </button>
            `).join("")}
            ${fCatFilter ? `<button type="button" class="chip" data-donut-cat="" style="cursor:pointer;font-size:11px;">✕ Limpar filtro</button>` : ""}
          </div>
        </div>
      ` : `<div style="font-size:12px;color:var(--muted);padding:10px 0;">Nenhum lançamento de ${mode === "expense" ? "despesa" : "receita"} válido nesta base.</div>`}
    </div>
  `;
}

function renderCashflowSvg(rows) {
  const byMonth = new Map();
  for (const r of rows || []) {
    if (r.valid === false) continue;
    const ym = String(r.date || todayLocalYMD()).slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(ym)) continue;
    const cur = byMonth.get(ym) || { ym, inc: 0, exp: 0 };
    const ev = Number(r.amount || 0) * (r.splitEvent ?? 1);
    if (ev >= 0) cur.inc += ev;
    else cur.exp += Math.abs(ev);
    byMonth.set(ym, cur);
  }
  const months = Array.from(byMonth.values()).sort((a, b) => a.ym.localeCompare(b.ym)).slice(-12);
  if (!months.length) return "";

  let acc = 0;
  months.forEach(m => { acc += (m.inc - m.exp); m.cum = acc; });
  const maxVal = Math.max(100, ...months.flatMap(m => [m.inc, m.exp, Math.abs(m.cum)]));

  const W = Math.max(460, months.length * 76 + 60);
  const H = 165;
  const padL = 36, padR = 18, padT = 16, padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const step = plotW / months.length;
  const barW = Math.min(20, Math.max(8, step * 0.28));

  const yForBar = (v) => padT + plotH - (v / maxVal) * plotH;
  const yForCum = (v) => {
    const norm = (v + maxVal) / (2 * maxVal);
    return padT + plotH - norm * plotH;
  };

  const barsSvg = months.map((m, i) => {
    const cx = padL + i * step + step / 2;
    const hIn = (m.inc / maxVal) * plotH;
    const hEx = (m.exp / maxVal) * plotH;
    return `
      <g>
        <rect x="${(cx - barW - 2).toFixed(1)}" y="${yForBar(m.inc).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, hIn).toFixed(1)}" rx="3" fill="#22c55e" opacity="0.88">
          <title>${esc(m.ym)} Entradas: ${esc(fmtBRL(m.inc))}</title>
        </rect>
        <rect x="${(cx + 2).toFixed(1)}" y="${yForBar(m.exp).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, hEx).toFixed(1)}" rx="3" fill="#ef4444" opacity="0.85">
          <title>${esc(m.ym)} Saídas: ${esc(fmtBRL(-m.exp))}</title>
        </rect>
        <text x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="var(--muted)" font-size="10" font-family="var(--font-mono)">${esc(m.ym.slice(2))}</text>
      </g>
    `;
  }).join("");

  const pts = months.map((m, i) => `${(padL + i * step + step / 2).toFixed(1)},${yForCum(m.cum).toFixed(1)}`).join(" ");
  const dots = months.map((m, i) => {
    const cx = (padL + i * step + step / 2).toFixed(1);
    const cy = yForCum(m.cum).toFixed(1);
    return `<circle cx="${cx}" cy="${cy}" r="3.5" fill="${m.cum >= 0 ? "#00f0b5" : "#fb7185"}" stroke="var(--bg)" stroke-width="1.5"><title>${esc(m.ym)} Saldo Acumulado: ${esc(fmtBRL(m.cum))}</title></circle>`;
  }).join("");

  return `
    <div class="card cashflow-svg-wrap" style="padding:12px 14px;margin-bottom:12px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
        <strong style="font-size:12.5px;">${svgIcon("trending-up", 13)} Fluxo de Caixa Mensal (Entradas × Saídas + Saldo Acumulado)</strong>
        <div style="display:flex;gap:12px;font-size:11px;color:var(--muted);">
          <span><span class="c-pos">■</span> Entradas</span>
          <span><span class="c-neg">■</span> Saídas</span>
          <span><span style="color:#00f0b5;">●</span> Saldo Acumulado</span>
        </div>
      </div>
      <div style="overflow-x:auto;">
        <svg viewBox="0 0 ${W} ${H}" style="width:100%;min-width:340px;height:155px;display:block;">
          <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--border)" stroke-width="1"/>
          <line x1="${padL}" y1="${(padT + plotH / 2).toFixed(1)}" x2="${W - padR}" y2="${(padT + plotH / 2).toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3" stroke-width="1"/>
          ${barsSvg}
          <polyline fill="none" stroke="#00f0b5" stroke-width="2" points="${pts}"/>
          ${dots}
        </svg>
      </div>
    </div>
  `;
}

function addMonthsYMD(ymd, offsetMonths) {
  const m = String(ymd || todayLocalYMD()).match(/^(\d{4})-(\d{2})-(\d{2})/);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1 + offsetMonths, Number(m[3])) : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function effectivePayStatus(row) {
  const st = row?.payStatus || "paid";
  if (st === "paid") return "paid";
  const due = row?.dueDate || row?.date || "";
  if (due && due < todayLocalYMD()) return "overdue";
  return st;
}

function normalizeRow(row, fallbackDate = "") {
  const r = row && typeof row === "object" ? row : {};
  const payerVal = getRowPayer(r);
  const amount = Number(r.amount || 0);
  const tags = Array.isArray(r.tags) ? r.tags.filter(Boolean) : [];
  const isReimb = Boolean(r.isReimbursement) || (amount < 0 && tags.some(t => /^#?reembols/i.test(String(t).trim())));
  return {
    id: r.id || uid("F"),
    date: r.date || fallbackDate || todayLocalYMD(),
    dueDate: r.dueDate || r.date || fallbackDate || todayLocalYMD(),
    payStatus: r.payStatus || "paid",
    desc: String(r.desc || "Lançamento").trim(),
    category: String(r.category || "").trim(),
    payer: payerVal,
    paidBy: payerVal,
    ref: r.ref || "Evento",
    valid: r.valid !== false,
    splitEvent: r.splitEvent !== undefined ? Number(r.splitEvent) : 1,
    splitPartner: r.splitPartner !== undefined ? Number(r.splitPartner) : 0,
    amount: isNaN(amount) ? 0 : amount,
    isReimbursement: isReimb,
    reimbursed: Boolean(r.reimbursed),
    receiptUrl: String(r.receiptUrl || "").trim(),
    tags,
    notes: String(r.notes || "")
  };
}

function ensureFinanceStructure(proj) {
  if (!proj.finance || typeof proj.finance !== "object") {
    proj.finance = { deductPromoters: false, ledger: [], promoters: [], lots: [] };
  }
  const fin = proj.finance;
  if (!Array.isArray(fin.ledger)) fin.ledger = [];
  fin.lots = normalizeFinanceLots(fin.lots);
  fin.promoters = normalizeFinancePromoters(fin.promoters);

  if (!Array.isArray(fin.workbooks) || !fin.workbooks.length) {
    fin.workbooks = [{
      id: "wb-main",
      name: "Planilha Principal",
      sheets: [{
        id: "sh-1",
        name: "Lançamentos",
        rows: fin.ledger.map(r => normalizeRow(r, proj.date))
      }]
    }];
  } else {
    fin.workbooks.forEach((wb, wi) => {
      if (!wb.id) wb.id = `wb-${wi + 1}`;
      if (!wb.name) wb.name = `Planilha ${wi + 1}`;
      if (!Array.isArray(wb.sheets) || !wb.sheets.length) {
        wb.sheets = [{ id: `sh-${wi + 1}-1`, name: "Lançamentos", rows: [] }];
      }
      wb.sheets.forEach((sh, si) => {
        if (!sh.id) sh.id = `sh-${wi + 1}-${si + 1}`;
        if (!sh.name) sh.name = `Aba ${si + 1}`;
        if (!Array.isArray(sh.rows)) sh.rows = [];
      });
    });

    // If external action/demo added entries directly into fin.ledger that aren't in active workbook, sync them in
    const activeWb = fin.workbooks.find(w => w.id === fin.activeWorkbookId) || fin.workbooks[0];
    const wbIds = new Set();
    activeWb.sheets.forEach(sh => sh.rows.forEach(r => { if (r?.id) wbIds.add(r.id); }));
    const missingFromWb = fin.ledger.filter(r => r?.id && !wbIds.has(r.id));
    if (missingFromWb.length && activeWb.sheets[0]) {
      // Only absorb if workbook was empty or had fewer items from external agent creation
      if (activeWb.sheets.every(s => s.rows.length === 0)) {
        activeWb.sheets[0].rows = fin.ledger.map(r => normalizeRow(r, proj.date));
      }
    }
  }

  const activeWb = fin.workbooks.find(w => w.id === fin.activeWorkbookId) || fin.workbooks[0];
  fin.activeWorkbookId = activeWb.id;
  const activeSh = activeWb.sheets.find(s => s.id === fin.activeSheetId) || activeWb.sheets[0];
  fin.activeSheetId = activeSh.id;

  if (!Array.isArray(fin.topCardsConfig) || !fin.topCardsConfig.length) {
    fin.topCardsConfig = structuredClone(DEFAULT_FINANCE_TOP_CARDS);
  }
  if (!fin.profitSplit || typeof fin.profitSplit !== "object") {
    fin.profitSplit = { mode: "simple", simpleCount: 2, participants: [] };
  }
  if (!Array.isArray(fin.profitSplit.participants)) fin.profitSplit.participants = [];
  if (!fin.profitSplit.simpleCount || fin.profitSplit.simpleCount < 1) fin.profitSplit.simpleCount = 2;

  return { fin, activeWb, activeSh };
}

/**
 * Mirrors all rows of the active workbook into proj.finance.ledger so Overview KPIs,
 * '@' finance mentions, and Tags always reflect the active workbook accurately.
 */
function syncActiveWorkbookToLedger(proj) {
  const { fin, activeWb } = ensureFinanceStructure(proj);
  const aggregated = [];
  const seen = new Set();
  for (const sh of activeWb.sheets) {
    for (const r of sh.rows) {
      if (!r) continue;
      const key = r.id || `${sh.id}-${aggregated.length}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // Keep direct object reference so edits remain consistent
      if (!r.paidBy && r.payer) r.paidBy = r.payer;
      if (!r.payer && r.paidBy) r.payer = r.paidBy;
      aggregated.push(r);
    }
  }
  fin.ledger = aggregated;
}

function getAllKnownPeople(proj) {
  const set = new Set();
  if (store.session?.name) set.add(store.session.name);
  (proj.team?.members || []).forEach(m => { if (m?.name) set.add(m.name); });
  (proj.crm || []).forEach(c => { if (c?.name) set.add(c.name); });
  (proj.finance?.ledger || []).forEach(r => {
    const p = getRowPayer(r);
    if (p && p !== "Equipe") set.add(p);
  });
  return Array.from(set).sort((a, b) => a.localeCompare(b, "pt-BR"));
}

// ==================== SAFE ARITHMETIC FORMULA EVALUATOR (NO EVAL) ====================
function evaluateSafeFormula(expr, vars) {
  const clean = String(expr || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (!clean.trim()) return 0;

  // Tokenize numbers, identifiers, operators, parens
  const tokens = [];
  let i = 0;
  while (i < clean.length) {
    const ch = clean[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      let numStr = "";
      while (i < clean.length && /[0-9.]/.test(clean[i])) numStr += clean[i++];
      const n = parseFloat(numStr);
      tokens.push({ type: "num", val: isNaN(n) ? 0 : n });
      continue;
    }
    if (/[a-z_]/.test(ch)) {
      let id = "";
      while (i < clean.length && /[a-z0-9_]/.test(clean[i])) id += clean[i++];
      tokens.push({ type: "num", val: Number(vars[id] ?? 0) });
      continue;
    }
    if ("+-*/()".includes(ch)) {
      tokens.push({ type: "op", val: ch });
      i++;
      continue;
    }
    i++;
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseExpr() {
    let left = parseTerm();
    while (peek()?.type === "op" && (peek().val === "+" || peek().val === "-")) {
      const op = consume().val;
      const right = parseTerm();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }

  function parseTerm() {
    let left = parseFactor();
    while (peek()?.type === "op" && (peek().val === "*" || peek().val === "/")) {
      const op = consume().val;
      const right = parseFactor();
      if (op === "*") left *= right;
      else left = right === 0 ? 0 : left / right;
    }
    return left;
  }

  function parseFactor() {
    const t = peek();
    if (!t) return 0;
    if (t.type === "op" && t.val === "+") { consume(); return parseFactor(); }
    if (t.type === "op" && t.val === "-") { consume(); return -parseFactor(); }
    if (t.type === "op" && t.val === "(") {
      consume();
      const val = parseExpr();
      if (peek()?.type === "op" && peek().val === ")") consume();
      return val;
    }
    if (t.type === "num") {
      consume();
      return t.val;
    }
    consume();
    return 0;
  }

  const res = parseExpr();
  return isFinite(res) ? res : 0;
}

function computeFinanceMetrics(fin, activeWb) {
  const allRows = [];
  activeWb.sheets.forEach(sh => sh.rows.forEach(r => allRows.push(r)));

  let totalIn = 0;
  let totalOutEvent = 0;
  let totalPartner = 0;
  let invalidSum = 0;
  let reimbPending = 0;
  let reimbDone = 0;
  const byCategory = new Map();

  allRows.forEach(item => {
    const amt = Number(item.amount || 0);
    if (item.valid === false) {
      invalidSum += amt;
      return;
    }
    const se = item.splitEvent !== undefined ? Number(item.splitEvent) : 1;
    const sp = item.splitPartner !== undefined ? Number(item.splitPartner) : 0;
    const evPart = amt * se;
    const ptPart = amt * sp;

    if (amt > 0) {
      totalIn += evPart;
    } else {
      totalOutEvent += evPart; // negative
      totalPartner += ptPart;  // negative
    }

    const catKey = String(item.category || "").trim().toLowerCase();
    if (catKey) {
      byCategory.set(catKey, (byCategory.get(catKey) || 0) + evPart);
    }

    if (isRowReimbursement(item)) {
      const absV = Math.abs(amt);
      if (item.reimbursed) reimbDone += absV;
      else reimbPending += absV;
    }
  });

  const lotsTotal = (fin.lots || []).reduce((acc, l) => acc + (Number(l.sold || 0) * Number(l.price || 0)), 0);
  const promComm = (fin.promoters || []).reduce((acc, p) => acc + (p.active ? Number(p.gross || 0) * (Number(p.rate || 0) / 100) : 0), 0);
  const taxCfg = fin.taxConfig || { ticketFeePct: 0, taxPct: 0, deductInProfit: false };
  const ticketFeeVal = lotsTotal * ((Number(taxCfg.ticketFeePct) || 0) / 100);
  const taxVal = totalIn * ((Number(taxCfg.taxPct) || 0) / 100);
  const totalTaxesAndFees = ticketFeeVal + taxVal;
  const netBalance = totalIn + totalOutEvent - (fin.deductPromoters ? promComm : 0) - (taxCfg.deductInProfit ? totalTaxesAndFees : 0);
  const marginPct = totalIn > 0 ? (netBalance / totalIn) * 100 : 0;

  return {
    allRows,
    totalIn,
    totalOutEvent,
    totalPartner,
    invalidSum,
    reimbPending,
    reimbDone,
    lotsTotal,
    promComm,
    ticketFeeVal,
    taxVal,
    totalTaxesAndFees,
    netBalance,
    marginPct,
    byCategory
  };
}

function evaluateCardDef(card, metrics, proj) {
  const formula = card.formula || "balance";
  const vars = {
    entradas: metrics.totalIn,
    receitas: metrics.totalIn,
    saidas: Math.abs(metrics.totalOutEvent),
    despesas: Math.abs(metrics.totalOutEvent),
    gastos: Math.abs(metrics.totalOutEvent),
    saldo: metrics.netBalance,
    lucro: metrics.netBalance,
    bilheteria: metrics.lotsTotal,
    promoters: metrics.promComm,
    reembolsos: metrics.reimbPending,
    parceiro: Math.abs(metrics.totalPartner),
    pendentes: metrics.invalidSum,
    confirmadas: Math.abs(metrics.totalOutEvent)
  };

  switch (formula) {
    case "income":
      return { value: metrics.totalIn, display: fmtBRL(metrics.totalIn), cls: "c-pos", sub: "Receitas válidas na base" };
    case "expense":
      return { value: metrics.totalOutEvent, display: fmtBRL(metrics.totalOutEvent), cls: "c-neg", sub: "Custos válidos na base" };
    case "balance":
    case "net_profit":
      return {
        value: metrics.netBalance,
        display: fmtBRL(metrics.netBalance),
        cls: metrics.netBalance >= 0 ? "c-pos" : "c-neg",
        sub: "Entradas − Saídas"
      };
    case "tickets":
      return {
        value: metrics.lotsTotal,
        display: fmtBRL(metrics.lotsTotal),
        cls: metrics.lotsTotal >= 0 ? "c-pos" : "c-neg",
        sub: `${(proj.finance?.lots || []).reduce((a, l) => a + Number(l.sold || 0), 0)} ingresso(s)`
      };
    case "margin":
      return {
        value: metrics.marginPct,
        display: `${metrics.marginPct.toFixed(1)}%`,
        cls: metrics.marginPct >= 0 ? "c-pos" : "c-neg",
        sub: "Lucro / Entradas"
      };
    case "reimbursements_pending":
      return {
        value: -metrics.reimbPending,
        display: fmtBRL(metrics.reimbPending > 0 ? -metrics.reimbPending : 0),
        cls: metrics.reimbPending > 0 ? "c-neg" : "c-pos",
        sub: metrics.reimbDone > 0 ? `Quitados: ${fmtBRL(metrics.reimbDone)}` : "A pagar à equipe"
      };
    case "partner":
      return {
        value: Math.abs(metrics.totalPartner),
        display: fmtBRL(Math.abs(metrics.totalPartner)),
        cls: Math.abs(metrics.totalPartner) > 0 ? "c-pos" : "",
        sub: `${proj.partnerLabel || "Parceiro"} (rateio)`
      };
    case "category_sum": {
      const cat = String(card.category || "").trim();
      const val = metrics.byCategory.get(cat.toLowerCase()) || 0;
      return {
        value: val,
        display: fmtBRL(val),
        cls: val >= 0 ? "c-pos" : "c-neg",
        sub: cat ? `Categoria: ${cat}` : "Defina uma categoria"
      };
    }
    case "custom": {
      const val = evaluateSafeFormula(card.customExpr || "", vars);
      return {
        value: val,
        display: fmtBRL(val),
        cls: val >= 0 ? "c-pos" : "c-neg",
        sub: card.customExpr || "Fórmula customizada"
      };
    }
    default:
      return { value: 0, display: fmtBRL(0), cls: "c-pos", sub: "" };
  }
}

// ==================== BRAZILIAN NUMBER & SPREADSHEET PARSERS ====================
function parseLocalizedAmount(raw) {
  if (typeof raw === "number") return isFinite(raw) ? raw : NaN;
  let s = String(raw ?? "").trim();
  if (!s) return NaN;
  let neg = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    neg = true;
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/R\$/gi, "").replace(/\s+/g, "");
  if (s.startsWith("-")) { neg = true; s = s.slice(1); }
  else if (s.startsWith("+")) { s = s.slice(1); }

  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma > lastDot) {
    // Brazilian format: 1.234,56
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (lastDot > lastComma && lastComma !== -1) {
    // US format: 1,234.56
    s = s.replace(/,/g, "");
  } else if (lastComma !== -1 && lastDot === -1) {
    s = s.replace(",", ".");
  }
  s = s.replace(/[^0-9.]/g, "");
  const n = parseFloat(s);
  if (isNaN(n)) return NaN;
  return neg ? -Math.abs(n) : n;
}

// Spreadsheet parsing (CSV/TSV/XLSX) unified in ../utils/spreadsheet.js

function normCol(s) {
  return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const FIN_COL_ALIASES = {
  desc: ["descricao", "description", "item", "lancamento", "titulo", "nome", "historico", "desc", "concept"],
  amount: ["valor", "amount", "total", "preco", "price", "quantia", "custo", "receita", "value", "valor r"],
  type: ["tipo", "type", "natureza", "entrada saida", "movimento"],
  date: ["data", "date", "dia", "vencimento", "pagamento"],
  category: ["categoria", "category", "centro de custo", "grupo", "area"],
  paidBy: ["pagador", "quem pagou", "pago por", "paid by", "payer", "origem", "responsavel", "membro"],
  ref: ["referente", "rateio", "ref"],
  reimb: ["reembolso", "reimbursement", "ressarcimento"],
  tags: ["tags", "tag", "etiquetas"],
  notes: ["observacoes", "observacao", "notas", "notes", "obs", "detalhes"]
};

function mapRowsToLedgerEntries(rows, projDate) {
  if (!Array.isArray(rows) || rows.length < 2) return [];
  const headers = rows[0].map(h => normCol(h));
  const map = [];
  const found = new Set();

  headers.forEach((h, i) => {
    let field = null;
    for (const [k, aliases] of Object.entries(FIN_COL_ALIASES)) {
      if (aliases.includes(h) || aliases.some(a => a.length >= 4 && h.includes(a))) {
        field = k;
        break;
      }
    }
    map[i] = field;
    if (field) found.add(field);
  });

  if (!found.has("desc")) map[0] = "desc";
  if (!found.has("amount") && headers.length > 1) map[1] = "amount";

  const entries = [];
  for (let r = 1; r < rows.length; r++) {
    const line = rows[r] || [];
    const rec = {
      date: projDate || todayLocalYMD(),
      desc: "",
      category: "",
      paidBy: "Equipe",
      ref: "Evento",
      amount: NaN,
      typeHint: "",
      isReimbursement: false,
      reimbursed: false,
      tags: [],
      notes: ""
    };

    line.forEach((val, i) => {
      const s = String(val || "").trim();
      if (!s) return;
      const f = map[i];
      if (!f) return;
      if (f === "amount") {
        const n = parseLocalizedAmount(s);
        if (!isNaN(n)) rec.amount = n;
      } else if (f === "type") {
        rec.typeHint = s.toLowerCase();
      } else if (f === "reimb") {
        rec.isReimbursement = /^(sim|yes|true|1|x|reembolso)$/i.test(s);
      } else if (f === "tags") {
        rec.tags = [...new Set(s.split(/[,;|]/).map(t => t.trim().replace(/^#/, "")).filter(Boolean))];
      } else if (f === "date") {
        const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
        rec.date = br ? `${br[3]}-${br[2]}-${br[1]}` : s;
      } else {
        rec[f] = s;
      }
    });

    if (!rec.desc && isNaN(rec.amount)) continue;
    if (!rec.desc) rec.desc = rec.category || `Item ${r}`;
    if (isNaN(rec.amount)) rec.amount = 0;
    if (rec.amount > 0 && /(saida|saída|despesa|gasto|debito|débito|expense|out)/.test(rec.typeHint)) {
      rec.amount = -Math.abs(rec.amount);
    }

    entries.push(normalizeRow({
      id: uid("F"),
      date: rec.date,
      desc: rec.desc,
      category: rec.category,
      payer: rec.paidBy,
      paidBy: rec.paidBy,
      ref: rec.ref,
      valid: true,
      splitEvent: 1,
      splitPartner: 0,
      amount: rec.amount,
      isReimbursement: rec.isReimbursement,
      reimbursed: false,
      tags: rec.tags,
      notes: rec.notes
    }, projDate));
  }
  return entries;
}

// ==================== FLOATING ENTRY EDITOR ====================
export function openNewFinanceModal(arg1, arg2 = null) {
  // Accept both (ui, existing) and (existing, ui)
  let ui = window.stageUi;
  let existing = null;
  if (arg1 && typeof arg1.toast === "function") {
    ui = arg1;
    existing = arg2 && typeof arg2 === "object" ? arg2 : null;
  } else {
    existing = arg1 && typeof arg1 === "object" ? arg1 : null;
    if (arg2 && typeof arg2.toast === "function") ui = arg2;
  }
  ui = getUi(ui);

  const proj = store.getActiveProject();
  if (!proj) return;
  const { fin, activeWb, activeSh } = ensureFinanceStructure(proj);
  const isEdit = Boolean(existing);

  const people = getAllKnownPeople(proj);
  const existingSplitKey = existing
    ? `${existing.splitEvent ?? 1}|${existing.splitPartner ?? 0}`
    : "1|0";

  const form = {
    desc: existing?.desc || "",
    amount: existing ? existing.amount : "",
    date: existing?.date || proj.date || todayLocalYMD(),
    dueDate: existing?.dueDate || existing?.date || proj.date || todayLocalYMD(),
    payStatus: existing?.payStatus || "paid",
    installments: 1,
    category: existing?.category || "",
    phase: existing?.phase || "",
    paidBy: existing ? getRowPayer(existing) : (store.session?.name || "Equipe"),
    splitVal: existingSplitKey === "0|1"
      ? "0|1|Parceiro"
      : existingSplitKey === "0.5|0.5"
        ? "0.5|0.5|Evento + Parceiro"
        : existingSplitKey === "0.5|0"
          ? "0.5|0|Evento + Próprio"
          : "1|0|Evento",
    valid: existing ? existing.valid !== false : true,
    isReimbursement: existing ? isRowReimbursement(existing) : false,
    reimbursed: Boolean(existing?.reimbursed),
    receiptUrl: existing?.receiptUrl || "",
    tags: (existing?.tags || []).join(", "),
    notes: existing?.notes || ""
  };

  const winId = isEdit ? `fin-edit-${existing.id}` : `fin-new-${Date.now().toString(36)}`;

  openFloatingWindow({
    id: winId,
    kind: "finance",
    title: isEdit ? `Lançamento ${existing.id}` : "Novo Lançamento Financeiro",
    subtitle: `${activeWb.name} • ${activeSh.name}`,
    icon: "finance",
    width: 580,
    height: 580,
    minWidth: 380,
    minHeight: 380,
    renderBody: (body) => {
      body.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:10px;height:100%;">
          <div class="field">
            <label>Descrição *</label>
            <input type="text" id="mFinDesc" data-mentions="1" value="${esc(form.desc)}" placeholder="Ex: Passagens, Cachê, Repasse Bilheteria..." data-collab-id="modal-fin-desc">
          </div>

          <div class="grid-3" style="gap:8px;">
            <div class="field">
              <label>Valor (R$) * <span style="font-weight:400;opacity:0.75;">(− gasto / + entrada)</span></label>
              <input type="number" step="0.01" id="mFinVal" value="${form.amount}" placeholder="-150.00">
            </div>
            <div class="field">
              <label>Data</label>
              <input type="date" id="mFinDate" value="${esc(form.date)}">
            </div>
            <div class="field">
              <label>Categoria</label>
              <input type="text" id="mFinCat" list="finCatList" value="${esc(form.category)}" placeholder="Ex: Marketing, Técnica">
              <datalist id="finCatList">
                ${DEFAULT_CATEGORIES.map(c => `<option value="${esc(c)}">`).join("")}
              </datalist>
            </div>
          </div>

          <div class="grid-3" style="gap:8px;">
            <div class="field">
              <label>Pago por / Origem</label>
              <input type="text" id="mFinPayer" list="finPeopleList" value="${esc(form.paidBy)}" placeholder="Membro, contato ou origem">
              <datalist id="finPeopleList">
                ${people.map(p => `<option value="${esc(p)}">`).join("")}
              </datalist>
            </div>
            <div class="field">
              <label>Fase do Projeto</label>
              <select id="mFinPhase">
                <option value="">Sem fase</option>
                ${store.getProjectPhases(proj).map(ph => `<option value="${esc(ph.name)}" ${form.phase === ph.name ? "selected" : ""}>${esc(ph.name)}</option>`).join("")}
              </select>
            </div>
            <div class="field">
              <label>Centro de Custo / Rateio</label>
              <select id="mFinSplit">
                <option value="1|0|Evento" ${form.splitVal.startsWith("1|0") ? "selected" : ""}>100% Evento</option>
                <option value="0|1|Parceiro" ${form.splitVal.startsWith("0|1") ? "selected" : ""}>100% ${esc(proj.partnerLabel || "Parceiro")} (Ressarcível)</option>
                <option value="0.5|0.5|Evento + Parceiro" ${form.splitVal.startsWith("0.5|0.5") ? "selected" : ""}>50% Evento / 50% ${esc(proj.partnerLabel || "Parceiro")}</option>
                <option value="0.5|0|Evento + Próprio" ${form.splitVal.startsWith("0.5|0") ? "selected" : ""}>50% Evento / 50% Próprio</option>
              </select>
            </div>
          </div>

          <div class="grid-3" style="gap:8px;">
            <div class="field">
              <label>Status de Pagamento</label>
              <select id="mFinPayStatus">
                <option value="paid" ${form.payStatus === "paid" ? "selected" : ""}>Pago / Confirmado</option>
                <option value="pending" ${form.payStatus === "pending" ? "selected" : ""}>Pendente / A Vencer</option>
                <option value="overdue" ${form.payStatus === "overdue" ? "selected" : ""}>Em Atraso</option>
              </select>
            </div>
            <div class="field">
              <label>Vencimento</label>
              <input type="date" id="mFinDueDate" value="${esc(form.dueDate)}">
            </div>
            ${!isEdit ? `
              <div class="field">
                <label>Parcelar / Recorrer (N meses)</label>
                <input type="number" id="mFinInstallments" min="1" max="36" step="1" value="1">
              </div>
            ` : `<div></div>`}
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:14px;padding:8px 10px;border:1px solid var(--border);border-radius:9px;background:rgba(255,255,255,0.02);">
            <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;cursor:pointer;">
              <input type="checkbox" id="mFinValid" ${form.valid ? "checked" : ""}> Válido no fechamento
            </label>
            <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;cursor:pointer;">
              <input type="checkbox" id="mFinReimb" ${form.isReimbursement ? "checked" : ""}> ↩ Marcar como Reembolso
            </label>
            <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;cursor:pointer;">
              <input type="checkbox" id="mFinReimbDone" ${form.reimbursed ? "checked" : ""}> ✓ Já Reembolsado
            </label>
          </div>

          <div class="grid-2" style="gap:8px;">
            <div class="field">
              <label>Tags (vírgula — #reembolso ativa rastreio)</label>
              <input type="text" id="mFinTags" value="${esc(form.tags)}" placeholder="Transporte, Técnica, #reembolso">
            </div>
            <div class="field">
              <label>Comprovante / Link NF-e (URL)</label>
              <input type="url" id="mFinReceipt" value="${esc(form.receiptUrl)}" placeholder="https://drive.google.com/...">
            </div>
          </div>

          <div class="field">
            <label>Observações (Rich Text & @menções)</label>
            <div id="mFinNotesHost"></div>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:auto;padding-top:10px;border-top:1px solid var(--border);flex-wrap:wrap;">
            <div>
              ${isEdit ? `<button type="button" class="btn btn-sm btn-danger" id="mDelFin">${svgIcon("trash", 13)} Excluir</button>` : ""}
            </div>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn btn-ghost" id="mCancel">Cancelar</button>
              <button type="button" class="btn btn-neon" id="mSaveFin">${isEdit ? "Salvar Alterações" : "Salvar Lançamento"}</button>
            </div>
          </div>
        </div>
      `;

      mountRichTextEditor(body.querySelector("#mFinNotesHost"), {
        value: form.notes,
        placeholder: "Comprovantes, chave PIX, detalhes do pagamento, @menções...",
        minHeight: 110,
        collabId: isEdit ? `fin-notes-${existing.id}` : "fin-notes-new",
        enableMentions: true,
        onChange: (html) => { form.notes = html; }
      });

      body.querySelector("#mCancel").onclick = () => closeFloatingWindow(winId);

      const delBtn = body.querySelector("#mDelFin");
      if (delBtn && isEdit) {
        delBtn.onclick = () => {
          ui.confirmModal("Mover Lançamento para Lixeira?", `Mover "${existing.desc || "este lançamento"}" para a lixeira (30 dias)?`, () => {
            store.pushUndoSnapshot(`Excluir lançamento ${existing.desc || ""}`);
            store.moveToTrash("finance", existing, existing.desc || "Lançamento");
            activeWb.sheets.forEach(sh => {
              sh.rows = sh.rows.filter(r => r.id !== existing.id);
            });
            syncActiveWorkbookToLedger(proj);
            store.save(true);
            closeFloatingWindow(winId);
            if (typeof ui.toastUndo === "function") ui.toastUndo(`Lançamento "${existing.desc || ""}" movido para a lixeira.`);
            else ui.toast("Lançamento movido para a lixeira.");
          });
        };
      }

      body.querySelector("#mSaveFin").onclick = () => {
        const desc = body.querySelector("#mFinDesc").value.trim();
        const amount = parseFloat(body.querySelector("#mFinVal").value);
        if (!desc || isNaN(amount)) return ui.toast("Informe descrição e valor válido.");

        const [se, sp, ref] = body.querySelector("#mFinSplit").value.split("|");
        const paidBy = body.querySelector("#mFinPayer").value.trim() || "Equipe";
        const tags = body.querySelector("#mFinTags").value.split(",").map(x => x.trim().replace(/^#/, "")).filter(Boolean);
        const isReimbChk = body.querySelector("#mFinReimb").checked || (amount < 0 && tags.some(t => /^reembols/i.test(t)));
        const reimbursed = body.querySelector("#mFinReimbDone").checked;

        const baseDate = body.querySelector("#mFinDate").value || proj.date || todayLocalYMD();
        const baseDue = body.querySelector("#mFinDueDate").value || baseDate;
        const payStatus = body.querySelector("#mFinPayStatus").value || "paid";
        const instCount = isEdit ? 1 : Math.max(1, Math.min(36, parseInt(body.querySelector("#mFinInstallments")?.value || "1", 10) || 1));

        const data = {
          date: baseDate,
          dueDate: baseDue,
          payStatus,
          desc,
          category: body.querySelector("#mFinCat").value.trim(),
          phase: body.querySelector("#mFinPhase")?.value || "",
          payer: paidBy,
          paidBy,
          ref,
          valid: body.querySelector("#mFinValid").checked,
          splitEvent: parseFloat(se),
          splitPartner: parseFloat(sp),
          amount,
          isReimbursement: amount < 0 ? isReimbChk : false,
          reimbursed: amount < 0 ? reimbursed : false,
          receiptUrl: (body.querySelector("#mFinReceipt")?.value || "").trim(),
          tags,
          notes: String(form.notes || "").trim()
        };

        if (isEdit) {
          Object.assign(existing, data);
        } else {
          for (let n = 0; n < instCount; n++) {
            const allExisting = activeWb.sheets.flatMap(s => s.rows);
            const newId = nextSeqId([...allExisting, ...fin.ledger], "F");
            const rowCopy = {
              ...data,
              id: newId,
              date: n === 0 ? baseDate : addMonthsYMD(baseDate, n),
              dueDate: n === 0 ? baseDue : addMonthsYMD(baseDue, n),
              desc: instCount > 1 ? `${desc} (${n + 1}/${instCount})` : desc,
              payStatus: n === 0 ? payStatus : "pending"
            };
            activeSh.rows.unshift(rowCopy);
          }
        }

        syncActiveWorkbookToLedger(proj);
        store.save(true);
        closeFloatingWindow(winId);
        ui.toast(isEdit ? "Lançamento atualizado!" : (instCount > 1 ? `${instCount} parcelas registradas!` : "Lançamento registrado!"));
      };
    },
    onClose: () => {}
  });
}

// ==================== KPI CARDS CONFIG MODAL ====================
function openCardsConfigModal(proj, ui) {
  ui = getUi(ui);
  const { fin } = ensureFinanceStructure(proj);
  let cards = fin.topCardsConfig.map(c => ({ ...c }));

  const renderModal = (body) => {
    body.innerHTML = `
      <div class="info-banner" style="font-size:12px;">
        Configure quais cards KPI aparecem no topo da Gestão Financeira, sua ordem, rótulo e fórmula.
        Para fórmulas personalizadas, use variáveis: <span class="mono">entradas, saidas, saldo, bilheteria, promoters, reembolsos, parceiro</span> e operadores <span class="mono">+ − * / ( )</span>.
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;max-height:360px;overflow-y:auto;padding-right:2px;">
        ${cards.map((c, idx) => `
          <div style="border:1px solid var(--border);border-radius:10px;padding:9px 10px;background:rgba(255,255,255,0.02);display:flex;flex-direction:column;gap:7px;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <input type="checkbox" data-cc-vis="${idx}" ${c.visible !== false ? "checked" : ""} title="Exibir card">
              <input type="text" data-cc-lbl="${idx}" value="${esc(c.label)}" placeholder="Rótulo do card" style="flex:1;min-width:130px;padding:5px 8px;font-size:12.5px;">
              <select data-cc-form="${idx}" style="flex:1;min-width:160px;padding:5px 8px;font-size:12px;">
                ${FORMULA_OPTIONS.map(f => `<option value="${f.id}" ${c.formula === f.id ? "selected" : ""}>${esc(f.label)}</option>`).join("")}
              </select>
              <button type="button" class="icon-btn" style="width:26px;height:26px;font-size:10px;" data-cc-up="${idx}" ${idx === 0 ? "disabled" : ""} title="Subir">▲</button>
              <button type="button" class="icon-btn" style="width:26px;height:26px;font-size:10px;" data-cc-dn="${idx}" ${idx === cards.length - 1 ? "disabled" : ""} title="Descer">▼</button>
              <button type="button" class="icon-btn" style="width:26px;height:26px;font-size:11px;color:var(--danger);" data-cc-del="${idx}" title="Remover">✕</button>
            </div>
            ${c.formula === "category_sum" ? `
              <input type="text" data-cc-cat="${idx}" value="${esc(c.category || "")}" placeholder="Nome exato da categoria (ex: Marketing, Merch)" style="padding:5px 8px;font-size:12px;">
            ` : ""}
            ${c.formula === "custom" ? `
              <input type="text" data-cc-expr="${idx}" value="${esc(c.customExpr || "")}" placeholder="Ex: entradas - despesas - promoters" class="mono" style="padding:5px 8px;font-size:12px;">
            ` : ""}
          </div>
        `).join("")}
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap;">
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn btn-sm" id="ccAdd">+ Novo Card</button>
          <button type="button" class="btn btn-sm btn-ghost" id="ccReset">↺ Padrão</button>
        </div>
        <div style="display:flex;gap:8px;">
          <button type="button" class="btn btn-ghost" id="ccCancel">Cancelar</button>
          <button type="button" class="btn btn-neon" id="ccSave">Salvar Cards</button>
        </div>
      </div>
    `;

    body.querySelectorAll("[data-cc-vis]").forEach(el => { el.onchange = () => { cards[Number(el.dataset.ccVis)].visible = el.checked; }; });
    body.querySelectorAll("[data-cc-lbl]").forEach(el => { el.oninput = () => { cards[Number(el.dataset.ccLbl)].label = el.value; }; });
    body.querySelectorAll("[data-cc-form]").forEach(el => {
      el.onchange = () => {
        cards[Number(el.dataset.ccForm)].formula = el.value;
        renderModal(body);
      };
    });
    body.querySelectorAll("[data-cc-cat]").forEach(el => { el.oninput = () => { cards[Number(el.dataset.ccCat)].category = el.value; }; });
    body.querySelectorAll("[data-cc-expr]").forEach(el => { el.oninput = () => { cards[Number(el.dataset.ccExpr)].customExpr = el.value; }; });
    body.querySelectorAll("[data-cc-up]").forEach(el => {
      el.onclick = () => {
        const i = Number(el.dataset.ccUp);
        if (i > 0) { [cards[i - 1], cards[i]] = [cards[i], cards[i - 1]]; renderModal(body); }
      };
    });
    body.querySelectorAll("[data-cc-dn]").forEach(el => {
      el.onclick = () => {
        const i = Number(el.dataset.ccDn);
        if (i < cards.length - 1) { [cards[i + 1], cards[i]] = [cards[i], cards[i + 1]]; renderModal(body); }
      };
    });
    body.querySelectorAll("[data-cc-del]").forEach(el => {
      el.onclick = () => {
        if (cards.length <= 1) return ui.toast("Mantenha pelo menos 1 card.");
        cards.splice(Number(el.dataset.ccDel), 1);
        renderModal(body);
      };
    });
    body.querySelector("#ccAdd").onclick = () => {
      cards.push({ id: uid("fc-"), label: "Novo Indicador", formula: "custom", customExpr: "entradas - saidas", visible: true, icon: "◆" });
      renderModal(body);
    };
    body.querySelector("#ccReset").onclick = () => {
      cards = structuredClone(DEFAULT_FINANCE_TOP_CARDS);
      renderModal(body);
    };
    body.querySelector("#ccCancel").onclick = () => ui.closeModal();
    body.querySelector("#ccSave").onclick = () => {
      fin.topCardsConfig = cards.map(c => ({ ...c, label: String(c.label || "KPI").trim() || "KPI" }));
      store.save(true);
      ui.closeModal();
      ui.toast("Cards KPI atualizados!");
    };
  };

  ui.openModal("Configurar Cards Financeiros", "", renderModal);
}

// ==================== IMPORT SPREADSHEET MODAL ====================
function openImportSpreadsheetModal(proj, ui) {
  ui = getUi(ui);
  const { fin, activeWb, activeSh } = ensureFinanceStructure(proj);

  let parsed = null;
  let errorMsg = "";
  let destMode = "current_sheet"; // "current_sheet" | "new_sheet" | "new_workbook"
  let newName = "";

  const renderModal = (body) => {
    body.innerHTML = `
      <div class="info-banner" style="font-size:12px;">
        Importe planilhas <strong>.csv</strong>, <strong>.tsv</strong> ou <strong>.xlsx</strong> (Excel).
        Valores em formato brasileiro (<span class="mono">1.234,56</span> ou <span class="mono">R$ -450,00</span>) são detectados automaticamente.
      </div>
      <div class="field">
        <label>Arquivo da Planilha</label>
        <input type="file" id="finImpFile" accept=".csv,.tsv,.txt,.xlsx" style="padding:8px;cursor:pointer;">
      </div>
      ${errorMsg ? `<div style="color:var(--danger);font-size:12.5px;padding:8px 10px;border:1px solid rgba(251,113,133,0.4);border-radius:8px;">✕ ${esc(errorMsg)}</div>` : ""}
      ${parsed ? `
        <div style="border:1px solid var(--border-strong);border-radius:10px;padding:10px 12px;background:rgba(34,197,94,0.06);display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
            <strong>✓ ${parsed.entries.length} lançamento(s) detectado(s)</strong>
            <span class="chip chip-blue">${esc(parsed.label)}</span>
          </div>
          ${parsed.entries.length ? `
            <div class="table-scroll-wrap table-wrap" style="max-height:160px;overflow:auto;">
              <table style="min-width:420px;font-size:11.5px;">
                <thead><tr><th>Data</th><th>Descrição</th><th>Categoria</th><th>Pago por</th><th class="num">Valor</th></tr></thead>
                <tbody>
                  ${parsed.entries.slice(0, 5).map(e => `
                    <tr>
                      <td class="mono">${esc(e.date)}</td>
                      <td>${esc(e.desc)}</td>
                      <td>${esc(e.category || "—")}</td>
                      <td>${esc(e.paidBy)}</td>
                      <td class="num ${e.amount >= 0 ? "c-pos" : "c-neg"}">${fmtBRL(e.amount)}</td>
                    </tr>
                  `).join("")}
                </tbody>
              </table>
            </div>
            ${parsed.entries.length > 5 ? `<div style="font-size:11px;color:var(--muted);">… e mais ${parsed.entries.length - 5} linha(s).</div>` : ""}
          ` : `<div style="font-size:12px;color:var(--warn);">Nenhuma linha válida encontrada.</div>`}
        </div>
        <div class="grid-2" style="gap:8px;">
          <div class="field">
            <label>Destino da Importação</label>
            <select id="finImpDest">
              <option value="current_sheet" ${destMode === "current_sheet" ? "selected" : ""}>Adicionar na aba atual (${esc(activeSh.name)})</option>
              <option value="new_sheet" ${destMode === "new_sheet" ? "selected" : ""}>Criar nova aba em "${esc(activeWb.name)}"</option>
              <option value="new_workbook" ${destMode === "new_workbook" ? "selected" : ""}>Criar nova Base / Planilha</option>
            </select>
          </div>
          ${destMode !== "current_sheet" ? `
            <div class="field">
              <label>${destMode === "new_workbook" ? "Nome da Nova Base" : "Nome da Nova Aba"}</label>
              <input type="text" id="finImpName" value="${esc(newName)}" placeholder="Ex: Custos Bar / Planilha Importada">
            </div>
          ` : `<div></div>`}
        </div>
      ` : ""}
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px;">
        <button type="button" class="btn btn-ghost" id="finImpCancel">Cancelar</button>
        <button type="button" class="btn btn-neon" id="finImpRun" ${!parsed || !parsed.entries.length ? "disabled" : ""}>
          Importar ${parsed?.entries?.length ? `(${parsed.entries.length})` : ""}
        </button>
      </div>
    `;

    body.querySelector("#finImpFile").onchange = async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      errorMsg = "";
      parsed = null;
      newName = f.name.replace(/\.[^.]+$/, "");
      try {
        const buf = await f.arrayBuffer();
        const u8 = new Uint8Array(buf);
        const isZip = u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4b && u8[2] === 0x03 && u8[3] === 0x04;
        let raw;
        if (isZip || f.name.toLowerCase().endsWith(".xlsx")) {
          raw = await parseXlsxFile(buf);
        } else {
          let txt = new TextDecoder("utf-8").decode(u8);
          if (txt.includes("\uFFFD")) {
            try { txt = new TextDecoder("windows-1252").decode(u8); } catch {}
          }
          raw = parseDelimited(txt);
        }
        parsed = { label: raw.label, entries: mapRowsToLedgerEntries(raw.rows, proj.date) };
      } catch (err) {
        errorMsg = err?.message || "Falha ao ler o arquivo.";
      }
      renderModal(body);
    };

    const destSel = body.querySelector("#finImpDest");
    if (destSel) destSel.onchange = (e) => { destMode = e.target.value; renderModal(body); };
    const nameInp = body.querySelector("#finImpName");
    if (nameInp) nameInp.oninput = (e) => { newName = e.target.value; };
    body.querySelector("#finImpCancel").onclick = () => ui.closeModal();

    body.querySelector("#finImpRun").onclick = () => {
      if (!parsed?.entries?.length) return;
      store.pushUndoSnapshot(`Importar planilha (${parsed.entries.length} lançamentos)`);
      void store.createSnapshot("Backup automático pré-planilha Financeiro", "auto");
      if (destMode === "current_sheet") {
        activeSh.rows.push(...parsed.entries);
      } else if (destMode === "new_sheet") {
        const shId = uid("sh-");
        activeWb.sheets.push({
          id: shId,
          name: newName.trim() || `Importada ${activeWb.sheets.length + 1}`,
          rows: parsed.entries
        });
        fin.activeSheetId = shId;
      } else {
        const wbId = uid("wb-");
        const shId = uid("sh-");
        fin.workbooks.push({
          id: wbId,
          name: newName.trim() || `Base ${fin.workbooks.length + 1}`,
          sheets: [{ id: shId, name: "Lançamentos", rows: parsed.entries }]
        });
        fin.activeWorkbookId = wbId;
        fin.activeSheetId = shId;
      }
      syncActiveWorkbookToLedger(proj);
      store.save(true);
      ui.closeModal();
      ui.toast(`${parsed.entries.length} lançamento(s) importado(s)!`);
    };
  };

  ui.openModal("Importar Planilha Financeira", "", renderModal);
}

function exportCsvRows(proj, rows, filenameSuffix, ui) {
  const header = ["ID", "Data", "Descrição", "Categoria", "Pago Por", "Centro/Rateio", "Válido", "Valor", "Parte Evento", "Parte Parceiro", "Reembolso", "Reembolsado", "Tags", "Observações"];
  const lines = [header];
  rows.forEach(x => {
    const amt = Number(x.amount || 0);
    lines.push([
      x.id || "",
      x.date || "",
      x.desc || "",
      x.category || "",
      getRowPayer(x),
      x.ref || "Evento",
      x.valid !== false ? "Sim" : "Não",
      amt.toFixed(2).replace(".", ","),
      (amt * (x.splitEvent ?? 1)).toFixed(2).replace(".", ","),
      (amt * (x.splitPartner ?? 0)).toFixed(2).replace(".", ","),
      isRowReimbursement(x) ? "Sim" : "Não",
      x.reimbursed ? "Sim" : "Não",
      (x.tags || []).join(", "),
      htmlToPlainText(x.notes || "")
    ]);
  });
  const csv = "\uFEFF" + lines.map(r => r.map(c => `"${String(c ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${String(proj.name || "stageos").replace(/[^\w\-]+/g, "_")}_${filenameSuffix}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  ui.toast(`CSV exportado (${rows.length} linha(s))!`);
}

// ==================== PROMOTERS & LOTS MODALS ====================
function openPromoterModal(ui, fin, existing = null) {
  const isEdit = Boolean(existing);
  ui.openModal(isEdit ? "Editar Promoter" : "Novo Promoter", `
    <div class="grid-2">
      <div class="field"><label>Nome do Promoter</label><input type="text" id="mpName" value="${esc(existing?.name || "")}" placeholder="Ex: Kaua / Musah"></div>
      <div class="field"><label>Código UTM / Cupom</label><input type="text" id="mpUtm" value="${esc(existing?.utm || "")}" placeholder="Ex: prom-03"></div>
    </div>
    <div class="grid-3">
      <div class="field"><label>Comissão (%)</label><input type="number" id="mpRate" step="0.5" value="${existing ? existing.rate : 15}"></div>
      <div class="field"><label>Ingressos</label><input type="number" id="mpTickets" value="${existing ? existing.tickets : 0}"></div>
      <div class="field"><label>Bruto (R$)</label><input type="number" id="mpGross" step="0.01" value="${existing ? existing.gross : 0}"></div>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px;">
      <button type="button" class="btn btn-ghost" id="mCancel">Cancelar</button>
      <button type="button" class="btn btn-neon" id="mSaveProm">${isEdit ? "Salvar" : "Adicionar Promoter"}</button>
    </div>
  `, (body) => {
    body.querySelector("#mCancel").onclick = () => ui.closeModal();
    body.querySelector("#mSaveProm").onclick = () => {
      const name = body.querySelector("#mpName").value.trim();
      if (!name) return ui.toast("Informe o nome do promoter.");
      const data = {
        name,
        utm: body.querySelector("#mpUtm").value.trim() || name.toLowerCase().replace(/\s+/g, "-"),
        rate: parseFloat(body.querySelector("#mpRate").value) || 0,
        tickets: parseInt(body.querySelector("#mpTickets").value || "0", 10),
        gross: parseFloat(body.querySelector("#mpGross").value) || 0
      };
      if (isEdit) Object.assign(existing, data);
      else fin.promoters.push({ id: "PR" + Date.now().toString(36), active: true, ...data });
      store.save(true);
      ui.closeModal();
      ui.toast(isEdit ? "Promoter atualizado!" : "Promoter adicionado!");
    };
  });
}

function openLotModal(ui, fin, existing = null) {
  ui = getUi(ui);
  const isEdit = Boolean(existing);
  ui.openModal(isEdit ? "Editar Lote de Ingressos" : "Novo Lote de Ingressos", `
    <div class="field"><label>Nome do Lote</label><input type="text" id="mlTitle" value="${esc(existing?.title || "")}" placeholder="Ex: Lote 3 — Porta"></div>
    <div class="grid-3">
      <div class="field"><label>Vendidos</label><input type="number" id="mlSold" min="0" value="${existing ? (existing.sold || 0) : 0}"></div>
      <div class="field"><label>Capacidade (opcional)</label><input type="number" id="mlCap" min="0" value="${existing ? (existing.capacity || 0) : 0}"></div>
      <div class="field"><label>Preço Unitário (R$)</label><input type="number" id="mlPrice" min="0" step="0.01" value="${existing ? (existing.price || 0) : 30}"></div>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap;">
      <div>
        ${isEdit ? `<button type="button" class="btn btn-danger btn-sm" id="mDelLot">${svgIcon("trash", 12)} Excluir Lote</button>` : ""}
      </div>
      <div style="display:flex;gap:8px;">
        <button type="button" class="btn btn-ghost" id="mCancel">Cancelar</button>
        <button type="button" class="btn btn-neon" id="mSaveLot">${isEdit ? "Salvar" : "Adicionar Lote"}</button>
      </div>
    </div>
  `, (body) => {
    body.querySelector("#mCancel").onclick = () => ui.closeModal();
    body.querySelector("#mDelLot")?.addEventListener("click", () => {
      const targetId = String(existing.id);
      ui.confirmModal("Excluir Lote?", `Remover "${existing.title || "lote"}"?`, () => {
        fin.lots = (fin.lots || []).filter((x) => x !== existing && String(x.id) !== targetId);
        store.save(true);
        ui.toast("Lote excluído.");
      });
    });
    body.querySelector("#mSaveLot").onclick = () => {
      const title = body.querySelector("#mlTitle").value.trim();
      if (!title) return ui.toast("Informe o nome do lote.");
      const data = {
        title,
        sold: Math.max(0, parseInt(body.querySelector("#mlSold").value || "0", 10) || 0),
        capacity: Math.max(0, parseInt(body.querySelector("#mlCap").value || "0", 10) || 0),
        price: Math.max(0, parseFloat(body.querySelector("#mlPrice").value) || 0)
      };
      if (isEdit) Object.assign(existing, data);
      else fin.lots.push({ id: uid("L"), ...data });
      store.save(true);
      ui.closeModal();
      ui.toast(isEdit ? "Lote atualizado!" : "Lote adicionado!");
    };
  });
}

// ==================== SHOTGUN MODAL (FINANCE) ====================
function openFinShotgunModal(proj, ui) {
  ui = getUi(ui);
  if (!store.state.settings) store.state.settings = {};
  const s = store.state.settings;
  let tab = "api";
  let events = [];
  let loading = false;
  let err = "";
  let parsed = null;
  let showKey = false;
  let replaceExistingLots = false;

  const renderModal = (body) => {
    body.innerHTML = `
      <div class="seg-control" style="margin-bottom:10px;">
        <button type="button" class="seg-btn ${tab === "api" ? "active" : ""}" id="fsgApi">${svgIcon("zap", 13)} API Shotgun</button>
        <button type="button" class="seg-btn ${tab === "csv" ? "active" : ""}" id="fsgCsv">${svgIcon("upload", 13)} Planilha Shotgun (CSV / XLSX)</button>
      </div>
      ${err ? `<div style="color:var(--danger);font-size:12px;margin-bottom:10px;padding:8px 10px;border:1px solid rgba(255,42,133,0.35);border-radius:8px;background:rgba(255,42,133,0.08);">${esc(err)}</div>` : ""}
      ${tab === "api" ? `
        <div class="field" style="margin-bottom:8px;">
          <label>Shotgun API Key / Token (Smartboard → Settings → Integrations)</label>
          <div style="display:flex;gap:6px;">
            <input type="${showKey ? "text" : "password"}" id="fsgKey" value="${esc(s.shotgunApiKey || "")}" placeholder="Cole seu token da API Shotgun...">
            <button type="button" class="btn btn-sm btn-ghost" id="fsgToggleKey" title="Mostrar/ocultar chave">${svgIcon(showKey ? "eye-off" : "eye", 13)}</button>
          </div>
        </div>
        <div class="grid-2" style="gap:8px;margin-bottom:10px;">
          <div class="field"><label>Organizer ID (opcional se a chave for JWT)</label><input type="text" id="fsgOrg" value="${esc(s.shotgunOrganizerId || "")}" placeholder="Ex: 262145"></div>
          <div class="field" style="display:flex;align-items:flex-end;">
            <button type="button" class="btn btn-neon btn-sm" id="fsgLoad" style="width:100%;" ${loading ? "disabled" : ""}>${svgIcon("refresh", 13)} ${loading ? "Consultando..." : "Listar Eventos"}</button>
          </div>
        </div>
        <label style="font-size:12px;display:inline-flex;align-items:center;gap:6px;cursor:pointer;margin-bottom:10px;color:var(--muted);">
          <input type="checkbox" id="fsgReplaceLots" ${replaceExistingLots ? "checked" : ""}> Substituir os lotes atuais pelos lotes importados da Shotgun
        </label>
        <div style="display:flex;flex-direction:column;gap:6px;max-height:240px;overflow-y:auto;">
          ${events.length ? events.map(ev => `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;">
              <div style="min-width:0;">
                <strong>${esc(ev.name)}</strong>
                <div style="font-size:11.5px;color:var(--muted);">
                  ${esc(ev.startTime || "—")} • <strong>${ev.sold || 0}</strong> vendido(s) • ${(ev.deals || []).length} lote(s)${(ev.promoters || []).length ? ` • ${ev.promoters.length} promoter(s)` : ""}
                </div>
              </div>
              <button type="button" class="btn btn-sm btn-neon" data-fsg-sync="${esc(ev.id)}">${svgIcon("download", 12)} Sincronizar</button>
            </div>
          `).join("") : `<div style="font-size:12px;color:var(--muted);padding:12px;text-align:center;border:1px dashed var(--border);border-radius:8px;">Informe sua API Key (e Organizer ID, se necessário) e clique em "Listar Eventos".</div>`}
        </div>
      ` : `
        <div class="field"><label>Planilha exportada da Shotgun Smartboard (.csv, .tsv ou .xlsx)</label><input type="file" id="fsgFile" accept=".csv,.tsv,.txt,.xlsx,.xls" style="padding:8px;cursor:pointer;"></div>
        <label style="font-size:12px;display:inline-flex;align-items:center;gap:6px;cursor:pointer;margin-top:6px;color:var(--muted);">
          <input type="checkbox" id="fsgReplaceLots" ${replaceExistingLots ? "checked" : ""}> Substituir os lotes atuais pelos lotes desta planilha
        </label>
        ${parsed ? `
          <div style="padding:10px;border:1px solid var(--border-strong);border-radius:8px;margin-top:8px;font-size:12.5px;display:flex;flex-direction:column;gap:6px;">
            <div>
              Detectados: <strong>${parsed.lots.length}</strong> lote(s) único(s)
              (<strong>${parsed.lots.reduce((a, l) => a + (Number(l.sold) || 0), 0)}</strong> ingressos vendidos),
              <strong>${(parsed.promoters || []).length}</strong> promoter(s),
              <strong>${parsed.ledgerEntries.length}</strong> lançamento(s) e
              <strong>${parsed.contacts.length}</strong> contato(s) CRM.
            </div>
            ${parsed.lots.length ? `
              <div style="display:flex;flex-wrap:wrap;gap:5px;">
                ${parsed.lots.slice(0, 8).map(l => `<span class="chip">${esc(l.title)}: <strong>${l.sold}x</strong></span>`).join("")}
              </div>
            ` : ""}
          </div>
          <div style="display:flex;justify-content:flex-end;margin-top:10px;">
            <button type="button" class="btn btn-neon" id="fsgApply">Importar Tudo</button>
          </div>
        ` : ""}
      `}
    `;
    body.querySelector("#fsgApi").onclick = () => { tab = "api"; err = ""; renderModal(body); };
    body.querySelector("#fsgCsv").onclick = () => { tab = "csv"; err = ""; renderModal(body); };
    body.querySelector("#fsgToggleKey")?.addEventListener("click", () => { showKey = !showKey; renderModal(body); });
    body.querySelector("#fsgKey")?.addEventListener("input", (e) => { s.shotgunApiKey = e.target.value.trim(); store.save(false, true); });
    body.querySelector("#fsgOrg")?.addEventListener("input", (e) => { s.shotgunOrganizerId = e.target.value.trim(); store.save(false, true); });
    body.querySelector("#fsgReplaceLots")?.addEventListener("change", (e) => { replaceExistingLots = e.target.checked; });
    body.querySelector("#fsgLoad")?.addEventListener("click", async () => {
      s.shotgunApiKey = (body.querySelector("#fsgKey")?.value || s.shotgunApiKey || "").trim();
      s.shotgunOrganizerId = (body.querySelector("#fsgOrg")?.value || s.shotgunOrganizerId || "").trim();
      store.save(false, true);
      if (!s.shotgunApiKey) {
        err = "Cole sua Chave de API (Token) da Shotgun acima para listar seus eventos.";
        renderModal(body);
        return;
      }
      loading = true; err = ""; renderModal(body);
      const res = await fetchShotgunEvents(s.shotgunApiKey, s.shotgunOrganizerId);
      loading = false;
      if (!res.ok) err = res.error || "Erro ao consultar Shotgun.";
      else events = res.events || [];
      renderModal(body);
    });
    body.querySelectorAll("[data-fsg-sync]").forEach(btn => {
      btn.onclick = async () => {
        btn.disabled = true; btn.textContent = "Sincronizando...";
        const res = await syncShotgunToProject(proj, s.shotgunApiKey, s.shotgunOrganizerId, btn.dataset.fsgSync, { replaceExistingLots });
        if (!res.ok) { err = res.error || "Erro ao sincronizar."; renderModal(body); return; }
        syncActiveWorkbookToLedger(proj);
        store.save(true);
        ui.closeModal();
        const sm = res.summary;
        const promoMsg = (sm.promotersAdded || sm.promotersUpdated) ? `, ${sm.promotersAdded + sm.promotersUpdated} promoter(s)` : "";
        ui.toast(`Shotgun sincronizado: +${sm.salesAdded} vendas, ${sm.lotsAdded + sm.lotsUpdated} lote(s)${promoMsg}, +${sm.crmAdded} contatos!`);
      };
    });
    body.querySelector("#fsgFile")?.addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      err = "";
      const payload = /\.xlsx?$/i.test(f.name) ? await f.arrayBuffer() : await f.text();
      const res = await parseShotgunSpreadsheetFile(f.name, payload);
      if (!res.ok) { err = res.error; parsed = null; }
      else { err = ""; parsed = res; }
      renderModal(body);
    });
    body.querySelector("#fsgApply")?.addEventListener("click", () => {
      if (!parsed) return;
      const sm = applyShotgunImportToProject(proj, parsed, { replaceExistingLots });
      syncActiveWorkbookToLedger(proj);
      store.save(true);
      ui.closeModal();
      const promoMsg = (sm.promotersAdded || sm.promotersUpdated) ? `, ${sm.promotersAdded + sm.promotersUpdated} promoter(s)` : "";
      ui.toast(`Shotgun importado: +${sm.salesAdded} vendas, ${sm.lotsAdded + sm.lotsUpdated} lote(s)${promoMsg}, +${sm.crmAdded} contatos!`);
    });
  };
  ui.openModal("Shotgun (API + Planilha)", "", renderModal);
}

function buildFinancePdfHtml(proj, fin, activeWb, metrics) {
  const split = fin.profitSplit || { mode: "simple", simpleCount: 2, participants: [] };
  const netProfit = metrics.netBalance;
  const reimbRows = metrics.allRows.filter(r => r.valid !== false && isRowReimbursement(r));

  let splitHtml = "";
  if (split.mode === "simple") {
    const n = Math.max(1, Number(split.simpleCount) || 2);
    const share = netProfit / n;
    splitHtml = `<p><strong>Modo Simples (÷ ${n}):</strong> Lucro Líquido <span class="${netProfit >= 0 ? "c-pos" : "c-neg"}">${fmtBRL(netProfit)}</span> → <strong>${fmtBRL(share)}</strong> por participante.</p>`;
  } else {
    const totalFixed = split.participants.reduce((a, p) => a + (Number(p.fixed) || 0), 0);
    const rem = netProfit - totalFixed;
    splitHtml = `<table><thead><tr><th>Participante</th><th class="num">Cota Fixa</th><th class="num">%</th><th class="num">Total</th></tr></thead><tbody>
      ${split.participants.map(p => {
        const fx = Number(p.fixed) || 0;
        const pct = Number(p.percent) || 0;
        const tot = fx + (p.basis === "total" ? netProfit : rem) * (pct / 100);
        return `<tr><td>${esc(p.name)}</td><td class="num">${fmtBRL(fx)}</td><td class="num">${pct}%</td><td class="num ${tot >= 0 ? "c-pos" : "c-neg"}">${fmtBRL(tot)}</td></tr>`;
      }).join("") || `<tr><td colspan="4">Sem participantes cadastrados.</td></tr>`}
    </tbody></table>`;
  }

  return `
    <h1>Relatório Financeiro — ${esc(proj.name)}</h1>
    <p class="muted">Base: ${esc(activeWb.name)} • Gerado em ${new Date().toLocaleString("pt-BR")}</p>
    <div class="kpi-row">
      <div class="kpi-box"><div class="muted">Entradas</div><div class="c-pos" style="font-size:16px;">${fmtBRL(metrics.totalIn)}</div></div>
      <div class="kpi-box"><div class="muted">Saídas</div><div class="c-neg" style="font-size:16px;">${fmtBRL(metrics.totalOutEvent)}</div></div>
      <div class="kpi-box"><div class="muted">Saldo Líquido</div><div class="${netProfit >= 0 ? "c-pos" : "c-neg"}" style="font-size:16px;">${fmtBRL(netProfit)}</div></div>
    </div>
    <h2>Lançamentos (${metrics.allRows.length})</h2>
    <table>
      <thead><tr><th>Data</th><th>Descrição</th><th>Categoria</th><th>Pago Por</th><th class="num">Valor</th></tr></thead>
      <tbody>
        ${metrics.allRows.map(r => `<tr><td>${esc(r.date || "")}</td><td>${esc(r.desc)}</td><td>${esc(r.category || "—")}</td><td>${esc(getRowPayer(r))}</td><td class="num ${Number(r.amount) >= 0 ? "c-pos" : "c-neg"}">${fmtBRL(r.amount)}</td></tr>`).join("")}
      </tbody>
    </table>
    <h2>Rateio de Lucro</h2>
    ${splitHtml}
    <h2>Reembolsos (${reimbRows.length})</h2>
    <table>
      <thead><tr><th>Pessoa</th><th>Descrição</th><th>Status</th><th class="num">Valor</th></tr></thead>
      <tbody>
        ${reimbRows.map(r => `<tr><td>${esc(getRowPayer(r))}</td><td>${esc(r.desc)}</td><td>${r.reimbursed ? "Reembolsado" : "Pendente"}</td><td class="num ${r.reimbursed ? "c-pos" : "c-neg"}">${fmtBRL(r.amount)}</td></tr>`).join("") || `<tr><td colspan="4">Nenhum reembolso registrado.</td></tr>`}
      </tbody>
    </table>
  `;
}

// ==================== MAIN RENDERER ====================
export function renderFinance(root, ui) {
  ui = getUi(ui);
  const proj = store.getActiveProject();
  if (!proj) return;

  const { fin, activeWb, activeSh } = ensureFinanceStructure(proj);
  syncActiveWorkbookToLedger(proj);
  const metrics = computeFinanceMetrics(fin, activeWb);
  const visibleCards = fin.topCardsConfig.filter(c => c.visible !== false);

  root.innerHTML = `
    <!-- Workbook (Base / Planilha) Switcher Bar -->
    <div class="card" style="padding:10px 14px;margin-bottom:12px;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;">
          <span style="font-size:11px;font-family:var(--font-mono);text-transform:uppercase;color:var(--muted);">${svgIcon("spreadsheet", 13)} Base / Planilha:</span>
          <select id="finWbSelect" style="width:auto;min-width:170px;max-width:260px;font-weight:700;">
            ${fin.workbooks.map(wb => `<option value="${esc(wb.id)}" ${wb.id === activeWb.id ? "selected" : ""}>${esc(wb.name)} (${wb.sheets.reduce((a, s) => a + s.rows.length, 0)})</option>`).join("")}
          </select>
          <button type="button" class="btn btn-sm" id="btnWbNew" title="Criar nova planilha / base">${svgIcon("plus", 12)} Nova Base</button>
          <button type="button" class="btn btn-sm btn-ghost" id="btnWbRename" title="Renomear base atual">${svgIcon("edit", 12)}</button>
          <button type="button" class="btn btn-sm btn-ghost" id="btnWbDup" title="Duplicar base atual">${svgIcon("duplicate", 12)}</button>
          ${fin.workbooks.length > 1 ? `<button type="button" class="btn btn-sm btn-danger" id="btnWbDel" title="Excluir base atual">${svgIcon("trash", 12)}</button>` : ""}
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm" id="btnFinBreakEven" title="Simulador de Cenários & Break-Even">${svgIcon("scale", 13)} Break-Even</button>
          <button type="button" class="btn btn-sm" id="btnFinShotgun" title="Sincronizar Shotgun via API ou Planilha">${svgIcon("ticket", 13)} Shotgun</button>
          <button type="button" class="btn btn-sm" id="btnFinCardsCfg" title="Configurar cards KPI do topo">${svgIcon("settings", 13)} Cards</button>
          <button type="button" class="btn btn-sm" id="btnFinImport" title="Importar CSV, TSV ou Excel (.xlsx)">${svgIcon("upload", 13)} Importar Planilha</button>
          <button type="button" class="btn btn-sm" id="btnFinExportSheet" title="Exportar aba atual para CSV">${svgIcon("download", 13)} Exportar CSV</button>
          <button type="button" class="btn btn-sm btn-ghost" id="btnFinExportAll" title="Exportar toda a base ativa para CSV">${svgIcon("download", 12)} Base Completa</button>
          <button type="button" class="btn btn-sm" id="btnFinExportPdf" title="Exportar Relatório Financeiro em PDF">${svgIcon("printer", 13)} Exportar PDF</button>
        </div>
      </div>
    </div>

    <!-- Customizable KPI Cards -->
    <div class="kpi-grid">
      ${visibleCards.map(card => {
        const res = evaluateCardDef(card, metrics, proj);
        const isBal = card.formula === "balance" || card.formula === "net_profit";
        const iconHtml = hasIcon(card.icon) ? svgIcon(card.icon, 13) : svgIcon("finance", 13);
        return `
          <div class="kpi">
            <div class="kpi-label">${iconHtml} ${esc(card.label)}</div>
            <div class="kpi-val ${res.cls}">${esc(res.display)}</div>
            ${isBal ? `
              <label style="font-size:11px;color:var(--muted);display:flex;align-items:center;gap:5px;margin-top:5px;cursor:pointer;line-height:1.25;">
                <input type="checkbox" id="chkDeductProm" style="flex-shrink:0;" ${fin.deductPromoters ? "checked" : ""}>
                <span>Abater promoters <span class="c-neg mono" style="white-space:nowrap;">(${fmtBRL(-metrics.promComm)})</span></span>
              </label>
            ` : `<div class="kpi-sub">${esc(res.sub)}</div>`}
          </div>
        `;
      }).join("")}
    </div>

    <!-- Module Sub-Tabs -->
    <div class="toolbar" style="flex-wrap:wrap;gap:8px;">
      <div class="seg-control" style="flex-wrap:wrap;">
        <button type="button" class="seg-btn ${finTab === "sheets" ? "active" : ""}" data-ftab="sheets">${svgIcon("spreadsheet", 13)} Planilhas & Lançamentos (${metrics.allRows.length})</button>
        <button type="button" class="seg-btn ${finTab === "budgets" ? "active" : ""}" data-ftab="budgets">${svgIcon("bar-chart", 13)} Orçado vs Realizado</button>
        <button type="button" class="seg-btn ${finTab === "reimbursements" ? "active" : ""}" data-ftab="reimbursements">${svgIcon("undo", 13)} Reembolsos ${metrics.reimbPending > 0 ? `(${fmtBRL(-metrics.reimbPending)})` : ""}</button>
        <button type="button" class="seg-btn ${finTab === "split" ? "active" : ""}" data-ftab="split">${svgIcon("scale", 13)} Rateio de Lucro</button>
        <button type="button" class="seg-btn ${finTab === "tickets" ? "active" : ""}" data-ftab="tickets">${svgIcon("ticket", 13)} Bilheteria & Shotgun</button>
      </div>
      <div class="toolbar-group">
        <button type="button" class="btn btn-sm btn-neon" id="btnFinAddRow">${svgIcon("plus", 13)} Novo Lançamento</button>
      </div>
    </div>

    <div id="finBody"></div>
  `;

  // Workbook controls
  root.querySelector("#finWbSelect").onchange = (e) => {
    fin.activeWorkbookId = e.target.value;
    const nextWb = fin.workbooks.find(w => w.id === fin.activeWorkbookId) || fin.workbooks[0];
    fin.activeSheetId = nextWb.sheets[0]?.id || "";
    syncActiveWorkbookToLedger(proj);
    store.save(true);
  };
  root.querySelector("#btnWbNew").onclick = () => {
    ui.promptModal("Nova Base / Planilha", "Nome da nova planilha financeira", "Ex: Fluxo Bar / Edição 2", (name) => {
      const wbId = uid("wb-");
      const shId = uid("sh-");
      fin.workbooks.push({ id: wbId, name, sheets: [{ id: shId, name: "Lançamentos", rows: [] }] });
      fin.activeWorkbookId = wbId;
      fin.activeSheetId = shId;
      syncActiveWorkbookToLedger(proj);
      store.save(true);
      ui.toast(`Base "${name}" criada!`);
    });
  };
  root.querySelector("#btnWbRename").onclick = () => {
    ui.promptModal("Renomear Base", "Novo nome para a base atual", activeWb.name, (name) => {
      activeWb.name = name;
      store.save(true);
      ui.toast("Base renomeada!");
    });
  };
  root.querySelector("#btnWbDup").onclick = () => {
    const clone = structuredClone(activeWb);
    clone.id = uid("wb-");
    clone.name = `${activeWb.name} (Cópia)`;
    clone.sheets.forEach(s => {
      s.id = uid("sh-");
      s.rows.forEach(r => { r.id = uid("F"); });
    });
    fin.workbooks.push(clone);
    fin.activeWorkbookId = clone.id;
    fin.activeSheetId = clone.sheets[0].id;
    syncActiveWorkbookToLedger(proj);
    store.save(true);
    ui.toast(`Base duplicada como "${clone.name}"!`);
  };
  root.querySelector("#btnWbDel")?.addEventListener("click", () => {
    ui.confirmModal("Excluir Base Financeira?", `Deseja excluir permanentemente a base "${activeWb.name}" e todas as suas abas?`, () => {
      fin.workbooks = fin.workbooks.filter(w => w.id !== activeWb.id);
      fin.activeWorkbookId = fin.workbooks[0].id;
      fin.activeSheetId = fin.workbooks[0].sheets[0].id;
      syncActiveWorkbookToLedger(proj);
      store.save(true);
      ui.toast("Base excluída.");
    });
  });

  root.querySelector("#btnFinBreakEven").onclick = () => openBreakEvenModal(proj, fin, metrics, ui);
  root.querySelector("#btnFinShotgun").onclick = () => openFinShotgunModal(proj, ui);
  root.querySelector("#btnFinCardsCfg").onclick = () => openCardsConfigModal(proj, ui);
  root.querySelector("#btnFinImport").onclick = () => openImportSpreadsheetModal(proj, ui);
  root.querySelector("#btnFinExportSheet").onclick = () => exportCsvRows(proj, activeSh.rows, `${activeWb.name}_${activeSh.name}`, ui);
  root.querySelector("#btnFinExportAll").onclick = () => exportCsvRows(proj, metrics.allRows, activeWb.name, ui);
  root.querySelector("#btnFinExportPdf").onclick = async () => {
    const html = buildFinancePdfHtml(proj, fin, activeWb, metrics);
    const fname = `${String(proj.name || "stageos").replace(/[^\w\-]+/g, "_")}_financeiro.pdf`;
    if (typeof ui.exportReportPdf === "function") {
      await ui.exportReportPdf(`Financeiro — ${proj.name}`, html, fname);
    } else if (window.electronAPI?.exportPdf) {
      const res = await window.electronAPI.exportPdf(html, fname);
      if (res?.ok) ui.toast("Relatório PDF salvo com sucesso!");
      else if (!res?.canceled) ui.toast(res?.message || "Erro ao exportar PDF.");
    } else {
      window.print();
    }
  };
  root.querySelector("#btnFinAddRow").onclick = () => openNewFinanceModal(ui, null);

  root.querySelectorAll("#chkDeductProm").forEach(chk => {
    chk.onchange = (e) => { fin.deductPromoters = e.target.checked; store.save(true); };
  });

  root.querySelectorAll("[data-ftab]").forEach(btn => {
    btn.onclick = () => {
      finTab = btn.dataset.ftab;
      renderFinance(root, ui);
    };
  });

  // Drag & Drop CSV/TSV/XLSX directly onto Finance tab
  root.ondragover = (e) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
      root.classList.add("chat-drop-active");
    }
  };
  root.ondragleave = () => root.classList.remove("chat-drop-active");
  root.ondrop = async (e) => {
    root.classList.remove("chat-drop-active");
    const file = e.dataTransfer?.files?.[0];
    if (!file || !/\.(csv|tsv|xlsx|txt)$/i.test(file.name)) return;
    e.preventDefault();
    try {
      const buf = await file.arrayBuffer();
      const u8 = new Uint8Array(buf);
      const isZip = u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4b && u8[2] === 0x03 && u8[3] === 0x04;
      let raw;
      if (isZip || file.name.toLowerCase().endsWith(".xlsx")) raw = await parseXlsxFile(buf);
      else raw = parseDelimited(new TextDecoder("utf-8").decode(u8));
      const entries = mapRowsToLedgerEntries(raw.rows, proj.date);
      if (!entries.length) return ui.toast("Nenhuma linha financeira válida encontrada.");
      activeSh.rows.push(...entries);
      syncActiveWorkbookToLedger(proj);
      store.save(true);
      ui.toast(`${entries.length} lançamento(s) importado(s) via Drag & Drop!`);
    } catch (err) {
      ui.toast(err?.message || "Erro ao importar planilha.");
    }
  };

  const body = root.querySelector("#finBody");
  if (finTab === "sheets") renderSheetsTab(body, proj, fin, activeWb, activeSh, ui);
  else if (finTab === "budgets") renderBudgetsTab(body, proj, fin, metrics, ui);
  else if (finTab === "reimbursements") renderReimbursementsTab(body, proj, fin, activeWb, ui);
  else if (finTab === "split") renderProfitSplitTab(body, proj, fin, metrics, ui);
  else renderTicketsTab(body, proj, fin, metrics, ui);
}

// ==================== ORÇADO VS REALIZADO POR CATEGORIA ====================
function renderBudgetsTab(body, proj, fin, metrics, ui) {
  if (!fin.categoryBudgets || typeof fin.categoryBudgets !== "object") fin.categoryBudgets = {};
  const spentByCat = new Map();
  metrics.allRows.forEach(r => {
    if (r.valid === false || Number(r.amount || 0) >= 0) return;
    const cat = String(r.category || "Sem categoria").trim();
    spentByCat.set(cat, (spentByCat.get(cat) || 0) + Math.abs(Number(r.amount || 0) * (r.splitEvent ?? 1)));
  });

  const allCats = [...new Set([...DEFAULT_CATEGORIES, ...Object.keys(fin.categoryBudgets), ...spentByCat.keys()])];
  const totalBudget = allCats.reduce((a, c) => a + (Number(fin.categoryBudgets[c]) || 0), 0);
  const totalSpent = allCats.reduce((a, c) => a + (spentByCat.get(c) || 0), 0);
  const diffTotal = totalBudget - totalSpent;

  body.innerHTML = `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
        <div>
          <h3 style="margin:0;">${svgIcon("bar-chart", 15)} Orçado vs Realizado por Categoria</h3>
          <div style="font-size:12px;color:var(--muted);margin-top:3px;">Defina o teto de gasto por categoria para monitorar desvios em tempo real.</div>
        </div>
        <div style="display:flex;gap:12px;flex-wrap:wrap;font-size:12.5px;">
          <span>Orçado: <strong class="mono">${fmtBRL(totalBudget)}</strong></span>
          <span>Realizado: <strong class="mono c-neg">${fmtBRL(-totalSpent)}</strong></span>
          <span>Saldo: <strong class="mono ${diffTotal >= 0 ? "c-pos" : "c-neg"}">${fmtBRL(diffTotal)}</strong></span>
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:10px;">
        ${allCats.map(cat => {
          const cap = Number(fin.categoryBudgets[cat] || 0);
          const spent = spentByCat.get(cat) || 0;
          if (!cap && !spent && !DEFAULT_CATEGORIES.includes(cat)) return "";
          const pct = cap > 0 ? Math.min(100, Math.round((spent / cap) * 100)) : (spent > 0 ? 100 : 0);
          const over = cap > 0 && spent > cap;
          const rem = cap - spent;
          return `
            <div class="budget-bar-row" style="border:1px solid var(--border);border-radius:10px;padding:10px 12px;background:rgba(255,255,255,0.02);">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px;">
                <strong>${esc(cat)}</strong>
                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                  <label style="font-size:11.5px;color:var(--muted);display:inline-flex;align-items:center;gap:5px;">
                    Teto R$:
                    <input type="number" step="50" min="0" data-bcap="${esc(cat)}" value="${cap || ""}" placeholder="0" style="width:95px;padding:4px 7px;text-align:right;font-size:12px;">
                  </label>
                  <span class="mono c-neg" style="font-size:12px;">Gasto: ${fmtBRL(-spent)}</span>
                  ${cap > 0 ? `<span class="mono ${over ? "c-neg" : "c-pos"}" style="font-size:12px;font-weight:700;">${over ? `Excedeu ${fmtBRL(rem)}` : `Resta ${fmtBRL(rem)}`} (${pct}%)</span>` : ""}
                </div>
              </div>
              <div class="progress-track" style="height:6px;">
                <div class="progress-fill" style="width:${pct}%;background:${over ? "#ef4444" : "#22c55e"};"></div>
              </div>
            </div>
          `;
        }).join("")}
      </div>
    </div>
  `;

  body.querySelectorAll("[data-bcap]").forEach(inp => {
    inp.onchange = () => {
      const cat = inp.dataset.bcap;
      const val = parseFloat(inp.value);
      if (!val || val <= 0) delete fin.categoryBudgets[cat];
      else fin.categoryBudgets[cat] = val;
      store.save(true);
    };
  });
}

function openBreakEvenModal(proj, fin, metrics, ui) {
  ui = getUi(ui);
  const lots = fin.lots || [];
  const lotsCap = lots.reduce((a, l) => a + Number(l.capacity || l.sold || 0), 0) || 200;
  const totalSold = lots.reduce((a, l) => a + Number(l.sold || 0), 0);
  const grossLots = lots.reduce((a, l) => a + Number(l.sold || 0) * Number(l.price || 0), 0);
  const avgPrice = totalSold > 0
    ? grossLots / totalSold
    : (lots.length ? lots.reduce((a, l) => a + Number(l.price || 0), 0) / lots.length : 50);
  const totalCosts = Math.abs(metrics.totalOutEvent);
  const feeRate = grossLots > 0 ? Math.min(0.3, (metrics.allRows.reduce((a, r) => a + Number(r.fee || 0), 0)) / grossLots) : 0.08;

  const savedCap = Number(fin.breakEvenBaseCap);
  let baseCap = Number.isFinite(savedCap) && savedCap > 0 ? Math.round(savedCap) : lotsCap;
  const savedOcc = Number(fin.breakEvenOcc);
  let occ = Number.isFinite(savedOcc) && savedOcc >= 0 && savedOcc <= 100 ? Math.round(savedOcc) : 75;

  const mountSim = (body) => {
    body.innerHTML = `
      <div class="breakeven-box" id="beSimBox">
        <div class="be-header-grid">
          <div class="be-cap-card">
            <label for="beBaseCapInput" class="be-micro-label">Capacidade base (pessoas / ingressos)</label>
            <div class="be-cap-controls">
              <button type="button" class="btn btn-sm btn-ghost be-step-btn" id="beCapDec" aria-label="Diminuir capacidade em 50">−50</button>
              <input type="number" id="beBaseCapInput" class="mono be-cap-input" min="1" max="1000000" step="10" value="${baseCap}" aria-label="Capacidade base">
              <button type="button" class="btn btn-sm btn-ghost be-step-btn" id="beCapInc" aria-label="Aumentar capacidade em 50">+50</button>
              <button type="button" class="btn btn-sm btn-ghost" id="beCapReset" title="Restaurar soma dos lotes (${lotsCap})" style="${baseCap === lotsCap ? "display:none;" : ""}">Lotes (${lotsCap})</button>
            </div>
          </div>

          <div class="be-meta-strip">
            <div class="be-meta-item">
              <span>Ticket médio</span>
              <strong class="mono c-pos">${fmtBRL(avgPrice)}</strong>
            </div>
            <div class="be-meta-item">
              <span>Custos totais</span>
              <strong class="mono c-neg">${fmtBRL(-totalCosts)}</strong>
            </div>
            <div class="be-meta-item">
              <span>Taxa est.</span>
              <strong class="mono">${Math.round(feeRate * 100)}%</strong>
            </div>
          </div>
        </div>

        <div class="be-slider-card">
          <div class="be-slider-head">
            <label for="beOccRange">
              Ocupação simulada: <strong class="mono be-occ-readout" id="beOccReadout">${occ}%</strong>
              <span class="be-tickets-pill mono" id="beTicketsReadout">0 ingressos</span>
            </label>
            <div class="be-presets" role="group" aria-label="Cenários rápidos de ocupação">
              <button type="button" class="btn btn-sm" data-be-preset="50">Conservador 50%</button>
              <button type="button" class="btn btn-sm" data-be-preset="75">Realista 75%</button>
              <button type="button" class="btn btn-sm" data-be-preset="100">Sold Out 100%</button>
            </div>
          </div>

          <div class="be-range-wrap">
            <input type="range" id="beOccRange" class="be-range-input" min="0" max="100" step="1" value="${occ}" aria-label="Ocupação simulada em porcentagem">
            <div class="be-scale-ticks mono" aria-hidden="true">
              <span>0%</span>
              <span>25%</span>
              <span>50%</span>
              <span>75%</span>
              <span>100%</span>
            </div>
          </div>

        </div>

        <div class="kpi-grid be-kpi-grid">
          <div class="kpi">
            <div class="kpi-label">Ponto de Equilíbrio</div>
            <div class="kpi-val" id="beKpiTickets">0 ing.</div>
            <div class="kpi-sub" id="beKpiPct">0% da capacidade</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">Receita Bruta Projetada</div>
            <div class="kpi-val c-pos" id="beKpiGross">R$ 0,00</div>
            <div class="kpi-sub" id="beKpiNet">Líquida: R$ 0,00</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">Resultado Projetado</div>
            <div class="kpi-val" id="beKpiProfit">R$ 0,00</div>
            <div class="kpi-sub" id="beKpiStatus">—</div>
          </div>
        </div>
      </div>
    `;

    const rangeEl = body.querySelector("#beOccRange");
    const capInput = body.querySelector("#beBaseCapInput");
    const capResetBtn = body.querySelector("#beCapReset");
    const occReadout = body.querySelector("#beOccReadout");
    const ticketsReadout = body.querySelector("#beTicketsReadout");
    const kpiTickets = body.querySelector("#beKpiTickets");
    const kpiPct = body.querySelector("#beKpiPct");
    const kpiGross = body.querySelector("#beKpiGross");
    const kpiNet = body.querySelector("#beKpiNet");
    const kpiProfit = body.querySelector("#beKpiProfit");
    const kpiStatus = body.querySelector("#beKpiStatus");
    const presetBtns = Array.from(body.querySelectorAll("[data-be-preset]"));

    const persistSim = () => {
      fin.breakEvenBaseCap = baseCap;
      fin.breakEvenOcc = occ;
      store.save(true, true);
    };

    const updateView = () => {
      const m = calculateBreakEvenMetrics({
        baseCapacity: baseCap,
        occupancyPct: occ,
        avgPrice,
        totalCosts,
        feeRate
      });

      rangeEl.style.setProperty("--be-pct", `${m.occupancyPct}%`);
      occReadout.textContent = `${m.occupancyPct}%`;
      ticketsReadout.textContent = `${m.simTickets} de ${m.baseCapacity} ing.`;

      kpiTickets.textContent = `${m.breakEvenTickets} ing.`;
      kpiPct.textContent = `${m.breakEvenPct}% da capacidade`;
      kpiGross.textContent = fmtBRL(m.simGross);
      kpiNet.textContent = `Líquida: ${fmtBRL(m.simNet)}`;
      kpiProfit.textContent = fmtBRL(m.simProfit);
      kpiProfit.classList.toggle("c-pos", m.isProfitable);
      kpiProfit.classList.toggle("c-neg", !m.isProfitable);
      kpiStatus.textContent = m.isProfitable ? "Acima do Break-Even" : "Abaixo do Break-Even";

      presetBtns.forEach(btn => {
        btn.classList.toggle("btn-neon", Number(btn.dataset.bePreset) === m.occupancyPct);
      });
      if (capResetBtn) {
        capResetBtn.style.display = baseCap === lotsCap ? "none" : "";
      }
    };

    // Smooth dragging: update DOM in-place on input (never destroy the range element!)
    rangeEl.addEventListener("input", () => {
      occ = Number(rangeEl.value);
      updateView();
    });
    rangeEl.addEventListener("change", persistSim);

    capInput.addEventListener("input", () => {
      const parsed = Math.round(Number(capInput.value));
      if (Number.isFinite(parsed) && parsed >= 1) {
        baseCap = Math.min(1000000, parsed);
        updateView();
      }
    });
    capInput.addEventListener("change", () => {
      const parsed = Math.round(Number(capInput.value));
      baseCap = Number.isFinite(parsed) && parsed >= 1 ? Math.min(1000000, parsed) : lotsCap;
      capInput.value = String(baseCap);
      updateView();
      persistSim();
    });

    const stepCap = (delta) => {
      baseCap = Math.max(1, Math.min(1000000, baseCap + delta));
      capInput.value = String(baseCap);
      updateView();
      persistSim();
    };
    body.querySelector("#beCapDec").onclick = () => stepCap(-50);
    body.querySelector("#beCapInc").onclick = () => stepCap(50);
    if (capResetBtn) {
      capResetBtn.onclick = () => {
        baseCap = lotsCap;
        capInput.value = String(baseCap);
        updateView();
        persistSim();
      };
    }

    presetBtns.forEach(btn => {
      btn.onclick = () => {
        occ = Number(btn.dataset.bePreset);
        rangeEl.value = String(occ);
        updateView();
        persistSim();
      };
    });

    updateView();
  };

  ui.openModal("Simulador de Cenários & Break-Even", "", mountSim);
}

// ==================== TAB 1: MULTI-SHEET SPREADSHEET ====================
function renderSheetsTab(body, proj, fin, activeWb, activeSh, ui) {
  const sheetCats = [...new Set(activeSh.rows.map(r => r.category).filter(Boolean))].sort();
  const sheetMonths = [...new Set(activeSh.rows.map(r => String(r.date || "").slice(0, 7)).filter(m => /^\d{4}-\d{2}$/.test(m)))].sort().reverse();
  const sheetIn = activeSh.rows.filter(r => r.valid !== false && Number(r.amount) > 0).reduce((a, r) => a + Number(r.amount) * (r.splitEvent ?? 1), 0);
  const sheetOut = activeSh.rows.filter(r => r.valid !== false && Number(r.amount) < 0).reduce((a, r) => a + Number(r.amount) * (r.splitEvent ?? 1), 0);
  const sheetBal = sheetIn + sheetOut;
  const reconciledCount = activeSh.rows.filter(r => r.reconciled).length;
  const allWbRows = activeWb.sheets.flatMap(s => s.rows);

  body.innerHTML = `
    <div class="grid-2" style="gap:10px;margin-bottom:2px;">
      ${renderCashflowSvg(allWbRows)}
      ${renderCategoryDonutSvg(allWbRows, fDonutMode)}
    </div>
    <!-- Sheet Tabs Strip -->
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        ${activeWb.sheets.map(sh => `
          <div style="display:inline-flex;align-items:center;border:1px solid ${sh.id === activeSh.id ? "var(--neon-cyan)" : "var(--border)"};border-radius:8px;background:${sh.id === activeSh.id ? "rgba(0,240,181,0.10)" : "var(--glass)"};overflow:hidden;">
            <button type="button" data-sh-pick="${esc(sh.id)}" style="background:none;border:none;color:var(--text);padding:6px 11px;font-size:12.5px;font-weight:${sh.id === activeSh.id ? "700" : "500"};cursor:pointer;">
              ${svgIcon("notes", 12)} ${esc(sh.name)} <span class="mono" style="font-size:10.5px;opacity:0.75;">(${sh.rows.length})</span>
            </button>
            ${sh.id === activeSh.id ? `
              <button type="button" data-sh-ren="${esc(sh.id)}" title="Renomear aba" style="background:none;border:none;color:var(--muted);padding:4px 6px;cursor:pointer;font-size:11px;">✎</button>
              ${activeWb.sheets.length > 1 ? `<button type="button" data-sh-del="${esc(sh.id)}" title="Excluir aba" style="background:none;border:none;color:var(--danger);padding:4px 7px 4px 2px;cursor:pointer;font-size:11px;">✕</button>` : ""}
            ` : ""}
          </div>
        `).join("")}
        <button type="button" class="btn btn-sm btn-ghost" id="btnShAdd">+ Nova Aba</button>
      </div>

      <div style="display:flex;align-items:center;gap:10px;font-size:12px;flex-wrap:wrap;">
        <span class="chip" id="finReconciledCounter">${svgIcon("check", 11)} Conferidos: <strong class="mono">${reconciledCount}/${activeSh.rows.length}</strong></span>
        <span>Aba: <strong class="mono c-pos">${fmtBRL(sheetIn)}</strong></span>
        <span><strong class="mono c-neg">${fmtBRL(sheetOut)}</strong></span>
        <span>Saldo: <strong class="mono ${sheetBal >= 0 ? "c-pos" : "c-neg"}">${fmtBRL(sheetBal)}</strong></span>
      </div>
    </div>

    <!-- Filters -->
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
      <input type="text" id="finSearchInput" value="${esc(fSearch)}" placeholder="Filtrar por descrição, pagador, categoria, tag..." style="flex:1 1 200px;max-width:320px;" data-collab-id="fin-search">
      <select id="finCatSel" style="width:auto;min-width:140px;">
        <option value="">Todas Categorias</option>
        ${sheetCats.map(c => `<option value="${esc(c)}" ${fCatFilter === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
      </select>
      <select id="finPhaseSel" style="width:auto;min-width:140px;">
        <option value="">Todas as Fases</option>
        ${store.getProjectPhases(proj).map(ph => `<option value="${esc(ph.name)}" ${fPhaseFilter === ph.name ? "selected" : ""}>${esc(ph.name)}</option>`).join("")}
      </select>
      <select id="finMonthSel" style="width:auto;min-width:125px;">
        <option value="">Todos os Meses</option>
        ${sheetMonths.map(m => `<option value="${esc(m)}" ${fMonthFilter === m ? "selected" : ""}>${esc(m)}</option>`).join("")}
      </select>
      <select id="finTypeSel" style="width:auto;min-width:135px;">
        <option value="">Todos os Tipos</option>
        <option value="in" ${fTypeFilter === "in" ? "selected" : ""}>Somente Entradas (+)</option>
        <option value="out" ${fTypeFilter === "out" ? "selected" : ""}>Somente Saídas (−)</option>
        <option value="pending" ${fTypeFilter === "pending" ? "selected" : ""}>Pendentes / A Vencer</option>
        <option value="reimb" ${fTypeFilter === "reimb" ? "selected" : ""}>Reembolsos (↩)</option>
      </select>
    </div>

    <!-- Responsive Table -->
    <div class="table-wrap table-scroll-wrap">
      <table>
        <thead>
          <tr>
            <th title="Válido no fechamento">Vál.</th>
            <th title="Conciliado / Conferido">Conf.</th>
            <th data-fsort="date" style="cursor:pointer;user-select:none;">Data ${fSortCol === "date" ? (fSortDir === "asc" ? "▲" : "▼") : ""}</th>
            <th data-fsort="desc" style="cursor:pointer;user-select:none;">Descrição / Status ${fSortCol === "desc" ? (fSortDir === "asc" ? "▲" : "▼") : ""}</th>
            <th data-fsort="category" style="cursor:pointer;user-select:none;">Categoria ${fSortCol === "category" ? (fSortDir === "asc" ? "▲" : "▼") : ""}</th>
            <th>Pago Por</th>
            <th data-fsort="payStatus" style="cursor:pointer;user-select:none;">Rateio ${fSortCol === "payStatus" ? (fSortDir === "asc" ? "▲" : "▼") : ""}</th>
            <th class="num" data-fsort="amount" style="cursor:pointer;user-select:none;">Valor ${fSortCol === "amount" ? (fSortDir === "asc" ? "▲" : "▼") : ""}</th>
            <th class="num">Evento</th>
            <th style="text-align:right;">Ações</th>
          </tr>
        </thead>
        <tbody id="finLedgerTbody"></tbody>
      </table>
    </div>
    <div id="finLedgerPager"></div>
  `;

  body.querySelectorAll("[data-sh-pick]").forEach(btn => {
    btn.onclick = () => {
      fin.activeSheetId = btn.dataset.shPick;
      store.save(false);
    };
  });
  body.querySelectorAll("[data-sh-ren]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const sh = activeWb.sheets.find(s => s.id === btn.dataset.shRen);
      if (!sh) return;
      ui.promptModal("Renomear Aba", "Novo nome da aba", sh.name, (name) => {
        sh.name = name;
        store.save(true);
      });
    };
  });
  body.querySelectorAll("[data-sh-del]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const sh = activeWb.sheets.find(s => s.id === btn.dataset.shDel);
      if (!sh || activeWb.sheets.length <= 1) return;
      ui.confirmModal("Excluir Aba?", `Remover a aba "${sh.name}" e seus ${sh.rows.length} lançamento(s)?`, () => {
        activeWb.sheets = activeWb.sheets.filter(s => s.id !== sh.id);
        fin.activeSheetId = activeWb.sheets[0].id;
        syncActiveWorkbookToLedger(proj);
        store.save(true);
        ui.toast("Aba removida.");
      });
    };
  });
  body.querySelector("#btnShAdd").onclick = () => {
    ui.promptModal("Nova Aba", "Nome da nova aba nesta base", "Ex: Custos Palco / Bar / Bilheteria", (name) => {
      const shId = uid("sh-");
      activeWb.sheets.push({ id: shId, name, rows: [] });
      fin.activeSheetId = shId;
      store.save(true);
      ui.toast(`Aba "${name}" criada!`);
    });
  };

  const renderRows = () => {
    const q = fSearch.trim().toLowerCase();
    const list = activeSh.rows.filter(x => {
      if (fCatFilter && (x.category || "") !== fCatFilter) return false;
      if (fPhaseFilter && (x.phase || "") !== fPhaseFilter) return false;
      if (fMonthFilter && !String(x.date || "").startsWith(fMonthFilter)) return false;
      if (fTypeFilter === "in" && Number(x.amount || 0) <= 0) return false;
      if (fTypeFilter === "out" && Number(x.amount || 0) >= 0) return false;
      if (fTypeFilter === "pending" && effectivePayStatus(x) === "paid") return false;
      if (fTypeFilter === "reimb" && !isRowReimbursement(x)) return false;
      if (q) {
        const hay = `${x.desc} ${x.category || ""} ${getRowPayer(x)} ${x.ref || ""} ${(x.tags || []).join(" ")} ${htmlToPlainText(x.notes)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => {
      const mul = fSortDir === "asc" ? 1 : -1;
      if (fSortCol === "amount") return (Number(a.amount || 0) - Number(b.amount || 0)) * mul;
      if (fSortCol === "desc") return String(a.desc || "").localeCompare(String(b.desc || ""), "pt-BR") * mul;
      if (fSortCol === "category") return String(a.category || "").localeCompare(String(b.category || ""), "pt-BR") * mul;
      if (fSortCol === "payStatus") return effectivePayStatus(a).localeCompare(effectivePayStatus(b)) * mul;
      return String(a.date || "").localeCompare(String(b.date || "")) * mul;
    });

    const paged = paginateItems(list, fPage, FIN_PAGE_SIZE);
    fPage = paged.page;

    const tb = body.querySelector("#finLedgerTbody");
    tb.innerHTML = paged.items.map(x => {
      const amt = Number(x.amount || 0);
      const isReimb = isRowReimbursement(x);
      const evAmt = amt * (x.splitEvent ?? 1);
      const notesSnippet = x.notes ? renderRichHtml(x.notes) : "";
      const pSt = effectivePayStatus(x);
      const pLabel = pSt === "paid" ? "Pago" : (pSt === "overdue" ? "Atrasado" : "Pendente");
      const pCls = pSt === "paid" ? "chip-cyan" : (pSt === "overdue" ? "chip-danger" : "chip-warn");
      return `
        <tr style="${x.valid === false ? "opacity:0.45;" : ""}" data-collab-id="fin-${esc(x.id)}" data-fin-id="${esc(x.id)}">
          <td><input type="checkbox" ${x.valid !== false ? "checked" : ""} data-fv="${esc(x.id)}" title="Incluir no fechamento"></td>
          <td><input type="checkbox" ${x.reconciled ? "checked" : ""} data-frec="${esc(x.id)}" title="Marcar lançamento como conciliado/conferido"></td>
          <td class="mono" style="white-space:nowrap;">
            <div>${esc(x.date || "")}</div>
            ${x.dueDate && x.dueDate !== x.date ? `<div style="font-size:10px;color:var(--muted);">Venc: ${esc(x.dueDate)}</div>` : ""}
          </td>
          <td style="min-width:190px;">
            <div style="font-weight:600;cursor:pointer;" data-fedit="${esc(x.id)}">${esc(x.desc)}</div>
            <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:3px;align-items:center;">
              <button type="button" class="pay-status-pill chip ${pCls}" data-fpst="${esc(x.id)}" title="Clique para alternar Pago / Pendente" style="font-size:10px;cursor:pointer;">${pLabel}</button>
              ${isReimb ? `<span class="chip ${x.reimbursed ? "chip-cyan" : "chip-warn"}" style="font-size:10px;">${x.reimbursed ? "✓ Reembolsado" : "↩ Reembolso"}</span>` : ""}
              ${(x.tags || []).slice(0, 4).map(tg => `<span class="chip chip-purple" style="font-size:10px;">#${esc(tg)}</span>`).join("")}
            </div>
            ${notesSnippet ? `<div style="font-size:11.5px;color:var(--muted);margin-top:3px;max-height:42px;overflow:hidden;">${notesSnippet}</div>` : ""}
          </td>
          <td style="white-space:nowrap;">${x.category ? `<span class="chip">${esc(x.category)}</span>` : `<span style="color:var(--muted);">—</span>`}</td>
          <td style="white-space:nowrap;"><strong>${esc(getRowPayer(x))}</strong></td>
          <td style="white-space:nowrap;"><span class="chip">${esc(x.ref || "Evento")}</span></td>
          <td class="num mono ${amt >= 0 ? "c-pos" : "c-neg"}" style="font-weight:700;white-space:nowrap;">${fmtBRL(amt)}</td>
          <td class="num mono ${x.valid !== false ? (evAmt >= 0 ? "c-pos" : "c-neg") : ""}" style="white-space:nowrap;">${x.valid !== false ? fmtBRL(evAmt) : "—"}</td>
          <td style="white-space:nowrap;text-align:right;">
            ${x.receiptUrl && /^https?:\/\//i.test(x.receiptUrl) ? `<button type="button" class="icon-btn" style="width:26px;height:26px;font-size:11px;display:inline-grid;color:var(--neon-cyan);" data-freceipt="${esc(x.receiptUrl)}" title="Abrir Comprovante / NF-e">${svgIcon("external", 11)}</button>` : ""}
            <button type="button" class="icon-btn" style="width:26px;height:26px;font-size:11px;display:inline-grid;" data-fedit="${esc(x.id)}" title="Editar lançamento">✎</button>
            <button type="button" class="icon-btn" style="width:26px;height:26px;font-size:11px;display:inline-grid;" data-fdel="${esc(x.id)}" title="Excluir lançamento">✕</button>
          </td>
        </tr>
      `;
    }).join("") || `<tr><td colspan="9" style="text-align:center;color:var(--muted);padding:24px;">Nenhum lançamento nesta aba. Clique em "+ Novo Lançamento" ou "📥 Importar Planilha".</td></tr>`;

    tb.querySelectorAll("[data-freceipt]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const url = btn.dataset.freceipt;
        if (window.electronAPI?.openExternal) window.electronAPI.openExternal(url);
        else window.open(url, "_blank", "noopener,noreferrer");
      };
    });
    tb.querySelectorAll("[data-fpst]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const it = activeSh.rows.find(x => x.id === btn.dataset.fpst);
        if (!it) return;
        it.payStatus = effectivePayStatus(it) === "paid" ? "pending" : "paid";
        syncActiveWorkbookToLedger(proj);
        store.save(true);
      };
    });
    tb.querySelectorAll("[data-frec]").forEach(chk => {
      chk.onchange = () => {
        const it = activeSh.rows.find(x => x.id === chk.dataset.frec);
        if (it) {
          it.reconciled = chk.checked;
          syncActiveWorkbookToLedger(proj);
          store.save(true, true);
          const cnt = activeSh.rows.filter(r => r.reconciled).length;
          const el = body.querySelector("#finReconciledCounter");
          if (el) el.innerHTML = `${svgIcon("check", 11)} Conferidos: <strong class="mono">${cnt}/${activeSh.rows.length}</strong>`;
        }
      };
    });
    tb.querySelectorAll("[data-fv]").forEach(chk => {
      chk.onchange = () => {
        const it = activeSh.rows.find(x => x.id === chk.dataset.fv);
        if (it) {
          it.valid = chk.checked;
          syncActiveWorkbookToLedger(proj);
          store.save(true);
        }
      };
    });
    tb.querySelectorAll("[data-fedit]").forEach(btn => {
      btn.onclick = () => {
        const it = activeSh.rows.find(x => x.id === btn.dataset.fedit);
        if (it) openNewFinanceModal(ui, it);
      };
    });
    tb.querySelectorAll("[data-fdel]").forEach(btn => {
      btn.onclick = () => {
        const it = activeSh.rows.find(x => x.id === btn.dataset.fdel);
        ui.confirmModal("Mover Lançamento para Lixeira?", `Mover "${it?.desc || "este lançamento"}" para a lixeira (30 dias)?`, () => {
          store.pushUndoSnapshot(`Excluir lançamento ${it?.desc || ""}`);
          if (it) store.moveToTrash("finance", it, it.desc || "Lançamento");
          activeSh.rows = activeSh.rows.filter(x => x.id !== btn.dataset.fdel);
          syncActiveWorkbookToLedger(proj);
          store.save(true);
          if (typeof ui.toastUndo === "function") ui.toastUndo(`Lançamento "${it?.desc || ""}" movido para a lixeira.`);
          else ui.toast("Lançamento movido para a lixeira.");
        });
      };
    });
    const pager = body.querySelector("#finLedgerPager");
    if (pager) {
      if (paged.totalPages > 1) {
        pager.innerHTML = `
          <div class="list-pagination-bar">
            <span class="mono" style="font-size:11.5px;color:var(--muted);">Mostrando ${paged.startIndex + 1}–${paged.endIndex} de ${paged.total} lançamentos</span>
            <div style="display:flex;align-items:center;gap:6px;">
              <button type="button" class="btn btn-sm" id="finPagePrev" ${paged.page <= 1 ? "disabled" : ""}>← Anterior</button>
              <span class="mono" style="font-size:11.5px;">Página ${paged.page}/${paged.totalPages}</span>
              <button type="button" class="btn btn-sm" id="finPageNext" ${paged.page >= paged.totalPages ? "disabled" : ""}>Próxima →</button>
            </div>
          </div>
        `;
        pager.querySelector("#finPagePrev")?.addEventListener("click", () => { fPage = Math.max(1, fPage - 1); renderRows(); });
        pager.querySelector("#finPageNext")?.addEventListener("click", () => { fPage = Math.min(paged.totalPages, fPage + 1); renderRows(); });
      } else {
        pager.innerHTML = "";
      }
    }
  };

  body.querySelectorAll("[data-donut-mode]").forEach(btn => {
    btn.onclick = () => {
      fDonutMode = btn.dataset.donutMode;
      renderSheetsTab(body, proj, fin, activeWb, activeSh, ui);
    };
  });
  body.querySelectorAll("[data-donut-cat]").forEach(btn => {
    btn.onclick = () => {
      const cat = btn.dataset.donutCat;
      fCatFilter = fCatFilter === cat ? "" : (cat === "Sem categoria" ? "" : cat);
      fPage = 1;
      renderSheetsTab(body, proj, fin, activeWb, activeSh, ui);
    };
  });
  const debouncedFinRows = debounce(() => { fPage = 1; renderRows(); }, 140);
  body.querySelector("#finSearchInput").oninput = (e) => { fSearch = e.target.value; debouncedFinRows(); };
  body.querySelector("#finCatSel").onchange = (e) => { fCatFilter = e.target.value; fPage = 1; renderRows(); };
  body.querySelector("#finPhaseSel").onchange = (e) => { fPhaseFilter = e.target.value; fPage = 1; renderRows(); };
  body.querySelector("#finMonthSel").onchange = (e) => { fMonthFilter = e.target.value; fPage = 1; renderRows(); };
  body.querySelector("#finTypeSel").onchange = (e) => { fTypeFilter = e.target.value; fPage = 1; renderRows(); };
  body.querySelectorAll("[data-fsort]").forEach(th => {
    th.onclick = () => {
      const col = th.dataset.fsort;
      if (fSortCol === col) fSortDir = fSortDir === "asc" ? "desc" : "asc";
      else { fSortCol = col; fSortDir = col === "amount" || col === "date" ? "desc" : "asc"; }
      renderSheetsTab(body, proj, fin, activeWb, activeSh, ui);
    };
  });
  renderRows();
}

// ==================== TAB 2: REIMBURSEMENT TRACKER ====================
function renderReimbursementsTab(body, proj, fin, activeWb, ui) {
  const allRows = activeWb.sheets.flatMap(sh => sh.rows.map(r => ({ row: r, sheetName: sh.name })));
  const reimbRows = allRows.filter(({ row }) => row.valid !== false && isRowReimbursement(row));

  // Group by member/contact (paidBy)
  const byPerson = new Map();
  reimbRows.forEach(({ row, sheetName }) => {
    const person = getRowPayer(row);
    if (!byPerson.has(person)) {
      byPerson.set(person, { person, owed: 0, paid: 0, items: [] });
    }
    const g = byPerson.get(person);
    const absV = Math.abs(Number(row.amount || 0));
    if (row.reimbursed) g.paid += absV;
    else g.owed += absV;
    g.items.push({ row, sheetName, absV });
  });

  // Also show general expense summary by payer (legacy Acerto de Contas)
  const allExpensesByPayer = new Map();
  allRows.forEach(({ row }) => {
    if (row.valid === false || Number(row.amount || 0) >= 0) return;
    const person = getRowPayer(row);
    const cur = allExpensesByPayer.get(person) || { total: 0, ev: 0, pt: 0, own: 0 };
    const absV = Math.abs(Number(row.amount || 0));
    const absEv = Math.abs(Number(row.amount || 0) * (row.splitEvent ?? 1));
    const absPt = Math.abs(Number(row.amount || 0) * (row.splitPartner ?? 0));
    cur.total += absV;
    cur.ev += absEv;
    cur.pt += absPt;
    cur.own += Math.max(0, absV - absEv - absPt);
    allExpensesByPayer.set(person, cur);
  });

  const groups = Array.from(byPerson.values()).sort((a, b) => b.owed - a.owed || b.paid - a.paid);
  const totalOwed = groups.reduce((a, g) => a + g.owed, 0);
  const totalPaid = groups.reduce((a, g) => a + g.paid, 0);

  body.innerHTML = `
    <div class="card" style="margin-bottom:14px;">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px;">
        <div>
          <h3 style="margin:0;">↩ Rastreio de Reembolsos por Membro / Contato</h3>
          <div style="font-size:12px;color:var(--muted);margin-top:3px;">
            Detecta automaticamente despesas marcadas como Reembolso ou com a tag <strong>#reembolso</strong>.
          </div>
        </div>
        <div style="display:flex;gap:12px;flex-wrap:wrap;">
          <div style="padding:6px 12px;border-radius:8px;border:1px solid var(--border);">
            <span style="font-size:11px;color:var(--muted);display:block;">Pendente a Pagar</span>
            <strong class="mono ${totalOwed > 0 ? "c-neg" : "c-pos"}">${fmtBRL(totalOwed > 0 ? -totalOwed : 0)}</strong>
          </div>
          <div style="padding:6px 12px;border-radius:8px;border:1px solid var(--border);">
            <span style="font-size:11px;color:var(--muted);display:block;">Já Reembolsado</span>
            <strong class="mono c-pos">${fmtBRL(totalPaid)}</strong>
          </div>
        </div>
      </div>

      ${groups.length ? `
        <div style="display:flex;flex-direction:column;gap:10px;">
          ${groups.map((g, gi) => `
            <div style="border:1px solid var(--border);border-radius:10px;padding:12px;background:rgba(255,255,255,0.02);">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <strong style="font-size:14.5px;">${svgIcon("user", 14)} ${esc(g.person)}</strong>
                  <span class="chip">${g.items.length} item(ns)</span>
                  ${g.owed > 0
                    ? `<span class="mono c-neg" style="font-weight:700;">A receber: ${fmtBRL(-g.owed)}</span>`
                    : `<span class="chip chip-cyan">✓ Tudo quitado</span>`}
                  ${g.paid > 0 ? `<span class="mono c-pos" style="font-size:12px;">Pago: ${fmtBRL(g.paid)}</span>` : ""}
                </div>
                ${g.owed > 0 ? `<button type="button" class="btn btn-sm btn-neon" data-reimb-all="${gi}">✓ Marcar Todos como Reembolsados</button>` : ""}
              </div>
              <div class="table-wrap table-scroll-wrap" style="border:none;">
                <table>
                  <thead>
                    <tr>
                      <th>Data</th>
                      <th>Descrição</th>
                      <th>Aba</th>
                      <th>Status</th>
                      <th class="num">Valor</th>
                      <th style="text-align:right;">Ação</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${g.items.map(({ row, sheetName, absV }) => `
                      <tr>
                        <td class="mono">${esc(row.date || "")}</td>
                        <td>${esc(row.desc)}</td>
                        <td><span class="chip">${esc(sheetName)}</span></td>
                        <td><span class="chip ${row.reimbursed ? "chip-cyan" : "chip-warn"}">${row.reimbursed ? "Reembolsado" : "Pendente"}</span></td>
                        <td class="num mono ${row.reimbursed ? "c-pos" : "c-neg"}" style="font-weight:700;">${fmtBRL(row.reimbursed ? absV : -absV)}</td>
                        <td style="text-align:right;white-space:nowrap;">
                          <button type="button" class="btn btn-sm ${row.reimbursed ? "btn-ghost" : "btn-neon"}" data-reimb-toggle="${esc(row.id)}">
                            ${row.reimbursed ? "↺ Reabrir" : "✓ Marcar como Reembolsado"}
                          </button>
                        </td>
                      </tr>
                    `).join("")}
                  </tbody>
                </table>
              </div>
            </div>
          `).join("")}
        </div>
      ` : `
        <div style="text-align:center;padding:24px;color:var(--muted);border:1px dashed var(--border);border-radius:10px;">
          Nenhum gasto marcado para reembolso ainda. Ao editar ou criar uma despesa negativa, marque <strong>"↩ Marcar como Reembolso"</strong> ou adicione a tag <strong>#reembolso</strong>.
        </div>
      `}
    </div>

    <!-- General Acerto por Pagador -->
    <div class="card">
      <h3>${svgIcon("users", 15)} Resumo Geral de Despesas por Pagador (Gastos Válidos)</h3>
      <div class="table-wrap table-scroll-wrap" style="border:none;">
        <table>
          <thead>
            <tr>
              <th>Quem Pagou</th>
              <th class="num">Total Pago</th>
              <th class="num">Parte Evento</th>
              <th class="num">Parte ${esc(proj.partnerLabel || "Parceiro")}</th>
              <th class="num">Parte Própria</th>
            </tr>
          </thead>
          <tbody>
            ${allExpensesByPayer.size ? Array.from(allExpensesByPayer.entries()).sort((a, b) => b[1].total - a[1].total).map(([p, d]) => `
              <tr data-collab-id="payer-${esc(p)}">
                <td><strong>${esc(p)}</strong></td>
                <td class="num mono c-neg">${fmtBRL(-d.total)}</td>
                <td class="num mono c-pos">${fmtBRL(d.ev)}</td>
                <td class="num mono">${fmtBRL(d.pt)}</td>
                <td class="num mono" style="color:var(--muted);">${fmtBRL(d.own)}</td>
              </tr>
            `).join("") : `<tr><td colspan="5" style="text-align:center;color:var(--muted);">Nenhum gasto válido registrado.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  body.querySelectorAll("[data-reimb-toggle]").forEach(btn => {
    btn.onclick = () => {
      const id = btn.dataset.reimbToggle;
      const found = allRows.find(x => x.row.id === id);
      if (!found) return;
      found.row.reimbursed = !found.row.reimbursed;
      syncActiveWorkbookToLedger(proj);
      store.save(true);
      ui.toast(found.row.reimbursed ? "Marcado como reembolsado!" : "Reembolso reaberto.");
    };
  });

  body.querySelectorAll("[data-reimb-all]").forEach(btn => {
    btn.onclick = () => {
      const g = groups[Number(btn.dataset.reimbAll)];
      if (!g) return;
      g.items.forEach(({ row }) => { row.reimbursed = true; });
      syncActiveWorkbookToLedger(proj);
      store.save(true);
      ui.toast(`Todos os reembolsos de ${g.person} foram quitados!`);
    };
  });
}

// ==================== TAB 3: SIMPLE & COMPLEX PROFIT SPLIT ====================
function renderProfitSplitTab(body, proj, fin, metrics, ui) {
  const split = fin.profitSplit;
  const netProfit = metrics.netBalance;
  const people = getAllKnownPeople(proj);

  // Complex split calculations
  const totalFixed = split.participants.reduce((a, p) => a + (Number(p.fixed) || 0), 0);
  const totalPct = split.participants.reduce((a, p) => a + (Number(p.percent) || 0), 0);
  const remainingAfterFixed = netProfit - totalFixed;

  const participantPayouts = split.participants.map(p => {
    const fixed = Number(p.fixed) || 0;
    const pct = Number(p.percent) || 0;
    const base = p.basis === "total" ? netProfit : remainingAfterFixed;
    const pctShare = base * (pct / 100);
    const total = fixed + pctShare;
    return { p, fixed, pct, pctShare, total };
  });
  const totalDistributed = participantPayouts.reduce((a, x) => a + x.total, 0);
  const undistributed = netProfit - totalDistributed;

  const simpleN = Math.max(1, Number(split.simpleCount) || 2);
  const simpleShare = netProfit / simpleN;

  body.innerHTML = `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
        <div>
          <h3 style="margin:0;">${svgIcon("scale", 15)} Rateio de Lucro do Projeto</h3>
          <div style="font-size:12px;color:var(--muted);margin-top:3px;">
            Lucro Líquido Base: <strong class="mono ${netProfit >= 0 ? "c-pos" : "c-neg"}">${fmtBRL(netProfit)}</strong>
          </div>
        </div>
        <div class="seg-control">
          <button type="button" class="seg-btn ${split.mode === "simple" ? "active" : ""}" id="psModeSimple">Rateio Simples (÷ N)</button>
          <button type="button" class="seg-btn ${split.mode === "complex" ? "active" : ""}" id="psModeComplex">Rateio Complexo (% + Cota Fixa)</button>
        </div>
      </div>

      ${split.mode === "simple" ? `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;align-items:end;">
          <div class="field">
            <label>Número de Artistas / Produtores (N ≥ 1)</label>
            <input type="number" id="psSimpleCount" min="1" max="500" step="1" value="${simpleN}" style="font-size:16px;font-weight:700;">
          </div>
          <div style="padding:14px;border-radius:11px;border:1px solid var(--border);background:rgba(255,255,255,0.02);">
            <div style="font-size:11.5px;color:var(--muted);">Lucro Líquido Total</div>
            <div class="mono ${netProfit >= 0 ? "c-pos" : "c-neg"}" style="font-size:20px;font-weight:800;">${fmtBRL(netProfit)}</div>
          </div>
          <div style="padding:14px;border-radius:11px;border:1px solid var(--border-strong);background:rgba(255,255,255,0.03);">
            <div style="font-size:11.5px;color:var(--muted);">Valor por Participante (1 / ${simpleN})</div>
            <div class="mono ${simpleShare >= 0 ? "c-pos" : "c-neg"}" style="font-size:22px;font-weight:800;">${fmtBRL(simpleShare)}</div>
          </div>
        </div>
      ` : `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <input type="text" id="psAddName" list="psPeopleList" placeholder="Nome do produtor / artista..." style="width:220px;">
            <datalist id="psPeopleList">
              ${people.map(p => `<option value="${esc(p)}">`).join("")}
            </datalist>
            <button type="button" class="btn btn-sm btn-neon" id="psAddBtn">+ Adicionar Participante</button>
          </div>
          <div style="font-size:12px;display:flex;gap:12px;flex-wrap:wrap;">
            <span>% Alocado: <strong class="mono ${totalPct > 100 ? "c-neg" : "c-pos"}">${totalPct.toFixed(1)}%</strong></span>
            <span>Cotas Fixas: <strong class="mono">${fmtBRL(totalFixed)}</strong></span>
            <span>Saldo Restante: <strong class="mono ${undistributed >= 0 ? "c-pos" : "c-neg"}">${fmtBRL(undistributed)}</strong></span>
          </div>
        </div>

        ${totalPct > 100 ? `
          <div style="margin-bottom:10px;padding:8px 10px;border-radius:8px;border:1px solid rgba(251,113,133,0.45);color:var(--danger);font-size:12px;">
            ⚠ Atenção: o total de percentuais ultrapassou 100% (${totalPct.toFixed(1)}%). Ajuste os percentuais para fechar o rateio.
          </div>
        ` : ""}

        <div class="table-wrap table-scroll-wrap">
          <table>
            <thead>
              <tr>
                <th>Participante</th>
                <th class="num">Cota Fixa (R$)</th>
                <th class="num">Percentual (%)</th>
                <th>Base do %</th>
                <th class="num">Parte %</th>
                <th class="num">Total a Receber</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${participantPayouts.length ? participantPayouts.map(({ p, pctShare, total }, idx) => `
                <tr>
                  <td><input type="text" data-psp-name="${idx}" value="${esc(p.name)}" style="min-width:140px;padding:5px 7px;"></td>
                  <td class="num"><input type="number" step="0.01" data-psp-fixed="${idx}" value="${Number(p.fixed || 0)}" style="width:100px;text-align:right;padding:5px 7px;"></td>
                  <td class="num"><input type="number" step="0.5" min="0" max="100" data-psp-pct="${idx}" value="${Number(p.percent || 0)}" style="width:78px;text-align:right;padding:5px 7px;"></td>
                  <td>
                    <select data-psp-basis="${idx}" style="width:auto;padding:5px 7px;font-size:12px;">
                      <option value="remaining" ${p.basis !== "total" ? "selected" : ""}>Sobre Restante</option>
                      <option value="total" ${p.basis === "total" ? "selected" : ""}>Sobre Total</option>
                    </select>
                  </td>
                  <td class="num mono ${pctShare >= 0 ? "c-pos" : "c-neg"}">${fmtBRL(pctShare)}</td>
                  <td class="num mono ${total >= 0 ? "c-pos" : "c-neg"}" style="font-weight:800;">${fmtBRL(total)}</td>
                  <td style="text-align:right;">
                    <button type="button" class="icon-btn" style="width:26px;height:26px;font-size:11px;color:var(--danger);" data-psp-del="${idx}" title="Remover">✕</button>
                  </td>
                </tr>
              `).join("") : `<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:20px;">Adicione participantes acima para configurar porcentagens, cotas fixas ou ambos.</td></tr>`}
            </tbody>
          </table>
        </div>
      `}
    </div>
  `;

  body.querySelector("#psModeSimple").onclick = () => { split.mode = "simple"; store.save(true); };
  body.querySelector("#psModeComplex").onclick = () => { split.mode = "complex"; store.save(true); };

  const simpleInp = body.querySelector("#psSimpleCount");
  if (simpleInp) {
    simpleInp.onchange = () => {
      split.simpleCount = Math.max(1, parseInt(simpleInp.value || "1", 10));
      store.save(true);
    };
  }

  const addBtn = body.querySelector("#psAddBtn");
  if (addBtn) {
    addBtn.onclick = () => {
      const inp = body.querySelector("#psAddName");
      const name = inp.value.trim() || `Participante ${split.participants.length + 1}`;
      split.participants.push({ id: uid("ps-"), name, fixed: 0, percent: 0, basis: "remaining" });
      store.save(true);
    };
  }

  body.querySelectorAll("[data-psp-name]").forEach(el => {
    el.onchange = () => { split.participants[Number(el.dataset.pspName)].name = el.value.trim() || "Participante"; store.save(true); };
  });
  body.querySelectorAll("[data-psp-fixed]").forEach(el => {
    el.onchange = () => { split.participants[Number(el.dataset.pspFixed)].fixed = parseFloat(el.value) || 0; store.save(true); };
  });
  body.querySelectorAll("[data-psp-pct]").forEach(el => {
    el.onchange = () => { split.participants[Number(el.dataset.pspPct)].percent = parseFloat(el.value) || 0; store.save(true); };
  });
  body.querySelectorAll("[data-psp-basis]").forEach(el => {
    el.onchange = () => { split.participants[Number(el.dataset.pspBasis)].basis = el.value; store.save(true); };
  });
  body.querySelectorAll("[data-psp-del]").forEach(el => {
    el.onclick = () => { split.participants.splice(Number(el.dataset.pspDel), 1); store.save(true); };
  });
}

// ==================== TAB 4: TICKETS, SHOTGUN ANALYTICS & PROMOTERS ====================
function renderTicketsTab(body, proj, fin, metrics, ui) {
  ui = getUi(ui);
  fin.promoters = normalizeFinancePromoters(fin.promoters);
  fin.lots = normalizeFinanceLots(fin.lots);
  const promoters = fin.promoters;
  const lots = fin.lots;
  const selectedLotIds = new Set();
  const totalSold = lots.reduce((a, l) => a + Number(l.sold || 0), 0);
  const totalCap = lots.reduce((a, l) => a + Number(l.capacity || 0), 0);
  const grossTickets = lots.reduce((a, l) => a + (Number(l.sold || 0) * Number(l.price || 0)), 0);
  const totalFees = (metrics?.allRows || []).reduce((a, r) => a + Number(r.fee || 0), 0);
  const netTickets = grossTickets - totalFees;
  const avgTicket = totalSold > 0 ? grossTickets / totalSold : 0;
  const occPct = totalCap > 0 ? Math.min(100, Math.round((totalSold / totalCap) * 100)) : 0;

  if (!fin.taxConfig || typeof fin.taxConfig !== "object") {
    fin.taxConfig = { ticketFeePct: 0, taxPct: 0, deductInProfit: false };
  }
  const tc = fin.taxConfig;
  const realNetRevenue = Math.max(0, metrics.totalIn) - metrics.ticketFeeVal - metrics.taxVal;

  body.innerHTML = `
    <div class="kpi-grid" style="margin-bottom:12px;">
      <div class="kpi"><div class="kpi-label">${svgIcon("ticket", 13)} Ingressos Vendidos</div><div class="kpi-val">${totalSold}${totalCap > 0 ? ` / ${totalCap}` : ""}</div><div class="kpi-sub">${totalCap > 0 ? `Ocupação: ${occPct}%` : "Cadastre capacidade nos lotes"}</div></div>
      <div class="kpi"><div class="kpi-label">${svgIcon("trending-up", 13)} Receita Bruta</div><div class="kpi-val c-pos">${fmtBRL(grossTickets)}</div><div class="kpi-sub">Soma dos lotes</div></div>
      <div class="kpi"><div class="kpi-label">${svgIcon("finance", 13)} Receita Líquida</div><div class="kpi-val c-pos">${fmtBRL(netTickets)}</div><div class="kpi-sub">${totalFees > 0 ? `Taxas: ${fmtBRL(-totalFees)}` : "Sem taxas registradas"}</div></div>
      <div class="kpi"><div class="kpi-label">${svgIcon("percent", 13)} Ticket Médio</div><div class="kpi-val c-pos">${fmtBRL(avgTicket)}</div><div class="kpi-sub">Por ingresso vendido</div></div>
    </div>

    <div class="card tax-summary-box" style="margin-bottom:12px;padding:12px 14px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
        <strong style="font-size:13px;">${svgIcon("percent", 14)} Calculadora de Taxas & Impostos</strong>
        <label style="font-size:12px;display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
          <input type="checkbox" id="chkTaxDeduct" ${tc.deductInProfit ? "checked" : ""}> Abater taxas/impostos do Lucro Líquido
        </label>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;align-items:end;">
        <div class="field"><label>Taxa Bilheteria (%)</label><input type="number" id="inpTaxTicketFee" min="0" max="50" step="0.5" value="${Number(tc.ticketFeePct || 0)}"></div>
        <div class="field"><label>Alíquota Impostos (%)</label><input type="number" id="inpTaxRate" min="0" max="50" step="0.5" value="${Number(tc.taxPct || 0)}"></div>
        <div style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;">
          <div style="font-size:11px;color:var(--muted);">Receita Bruta</div>
          <strong class="mono c-pos">${fmtBRL(metrics.totalIn)}</strong>
        </div>
        <div style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;">
          <div style="font-size:11px;color:var(--muted);">Taxas + Impostos</div>
          <strong class="mono c-neg">${fmtBRL(-metrics.totalTaxesAndFees)}</strong>
        </div>
        <div style="padding:8px 10px;border:1px solid var(--border-strong);border-radius:8px;">
          <div style="font-size:11px;color:var(--muted);">Receita Líquida Real</div>
          <strong class="mono ${realNetRevenue >= 0 ? "c-pos" : "c-neg"}">${fmtBRL(realNetRevenue)}</strong>
        </div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
          <h3 style="margin:0;">${svgIcon("megaphone", 15)} Promoters & Comissões</h3>
          <button type="button" class="btn btn-sm" id="btnAddProm">${svgIcon("plus", 12)} Promoter</button>
        </div>
        <div class="table-wrap table-scroll-wrap" style="border:none;">
          <table style="width:100%;min-width:0;table-layout:auto;">
            <thead><tr><th style="width:32px;padding:6px 4px;">Atv</th><th style="padding:6px 6px;">Promoter</th><th class="num" style="width:54px;padding:6px 4px;">%</th><th class="num" style="width:42px;padding:6px 4px;">Ing.</th><th class="num" style="padding:6px 4px;">Bruto</th><th class="num" style="padding:6px 4px;">Comissão</th><th style="width:62px;padding:6px 4px;"></th></tr></thead>
            <tbody>
              ${promoters.map((p, idx) => `
                <tr data-collab-id="prom-${esc(p.id)}">
                  <td style="padding:6px 4px;"><input type="checkbox" ${p.active ? "checked" : ""} data-pact="${esc(p.id)}" data-pidx="${idx}"></td>
                  <td style="padding:6px 6px;max-width:130px;overflow:hidden;text-overflow:ellipsis;"><strong>${esc(p.name)}</strong><div style="font-size:11px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;">${esc(p.utm)}</div></td>
                  <td class="num" style="padding:6px 4px;"><input type="number" value="${Number(p.rate || 0)}" step="0.5" style="width:48px;padding:3px 4px;text-align:right;" data-prate="${esc(p.id)}" data-pidx="${idx}"></td>
                  <td class="num" style="padding:6px 4px;">${Number(p.tickets || 0)}</td>
                  <td class="num mono c-pos" style="padding:6px 4px;white-space:nowrap;">${fmtBRL(Number(p.gross || 0))}</td>
                  <td class="num mono c-neg" style="padding:6px 4px;white-space:nowrap;">${fmtBRL(p.active ? -(Number(p.gross || 0) * (Number(p.rate || 0) / 100)) : 0)}</td>
                  <td style="white-space:nowrap;padding:6px 4px;text-align:right;">
                    <button type="button" class="icon-btn" style="width:24px;height:24px;font-size:11px;display:inline-grid;" data-pedit="${esc(p.id)}" data-pidx="${idx}" title="Editar">${svgIcon("edit", 11)}</button>
                    <button type="button" class="icon-btn" style="width:24px;height:24px;font-size:11px;display:inline-grid;color:var(--danger);" data-pdel="${esc(p.id)}" data-pidx="${idx}" title="Excluir">${svgIcon("trash", 11)}</button>
                  </td>
                </tr>
              `).join("") || `<tr><td colspan="7" style="text-align:center;color:var(--muted);">Nenhum promoter cadastrado.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
          <h3 style="margin:0;">${svgIcon("ticket", 15)} Lotes de Ingressos (${lots.length})</h3>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <button type="button" class="btn btn-sm btn-neon" id="btnTicketsShotgun">${svgIcon("zap", 12)} Importar Shotgun</button>
            <button type="button" class="btn btn-sm" id="btnAddLot">${svgIcon("plus", 12)} Lote</button>
            ${lots.length ? `<button type="button" class="btn btn-sm btn-danger" id="btnDelSelectedLots" style="display:none;">${svgIcon("trash", 12)} Excluir (<span id="selLotsCount">0</span>)</button>` : ""}
            ${lots.length > 1 ? `<button type="button" class="btn btn-sm btn-ghost" id="btnClearAllLots" title="Remover todos os lotes">${svgIcon("trash", 12)} Limpar</button>` : ""}
          </div>
        </div>
        ${lots.map((l, idx) => {
          const cap = Number(l.capacity || 0);
          const sold = Number(l.sold || 0);
          const price = Number(l.price || 0);
          const pct = cap > 0 ? Math.min(100, Math.round((sold / cap) * 100)) : 0;
          return `
          <div class="lot-row-card" data-lot-id="${esc(l.id)}" style="padding:9px 10px;border:1px solid var(--border);border-radius:8px;margin-bottom:8px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:8px;min-width:0;flex:1;">
                <input type="checkbox" data-lsel="${esc(l.id)}" aria-label="Selecionar lote ${esc(l.title)}" style="flex-shrink:0;cursor:pointer;">
                <div style="min-width:0;">
                  <strong>${esc(l.title)}</strong>
                  <div style="font-size:11.5px;color:var(--muted);">${sold}${cap > 0 ? `/${cap} (${pct}%)` : ""} vendidos × ${fmtBRL(price)}</div>
                </div>
              </div>
              <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                <strong class="mono c-pos">${fmtBRL(sold * price)}</strong>
                <button type="button" class="icon-btn" style="width:28px;height:28px;" data-ledit="${esc(l.id)}" data-lidx="${idx}" title="Editar lote" aria-label="Editar lote ${esc(l.title)}">${svgIcon("edit", 12)}</button>
                <button type="button" class="icon-btn" style="width:28px;height:28px;color:var(--danger);" data-ldel="${esc(l.id)}" data-lidx="${idx}" title="Excluir lote" aria-label="Excluir lote ${esc(l.title)}">${svgIcon("trash", 12)}</button>
              </div>
            </div>
            ${cap > 0 ? `<div class="progress-track" style="height:4px;margin-top:6px;"><div class="progress-fill" style="width:${pct}%;"></div></div>` : ""}
          </div>`;
        }).join("") || `<div style="color:var(--muted);font-size:12.5px;padding:12px;border:1px dashed var(--border);border-radius:8px;text-align:center;">Nenhum lote cadastrado. Crie um lote manualmente ou clique em <strong>Importar Shotgun</strong>.</div>`}
      </div>
    </div>
  `;

  body.querySelector("#inpTaxTicketFee")?.addEventListener("change", (e) => {
    fin.taxConfig.ticketFeePct = Math.max(0, parseFloat(e.target.value) || 0);
    store.save(true);
  });
  body.querySelector("#inpTaxRate")?.addEventListener("change", (e) => {
    fin.taxConfig.taxPct = Math.max(0, parseFloat(e.target.value) || 0);
    store.save(true);
  });
  body.querySelector("#chkTaxDeduct")?.addEventListener("change", (e) => {
    fin.taxConfig.deductInProfit = e.target.checked;
    store.save(true);
  });

  const findPromoter = (el) => {
    const id = String(el.dataset.pact || el.dataset.prate || el.dataset.pedit || el.dataset.pdel || "");
    const idx = Number(el.dataset.pidx);
    return promoters.find((x) => String(x.id) === id) || (Number.isInteger(idx) ? promoters[idx] : null);
  };

  const findLot = (el) => {
    const id = String(el.dataset.ledit || el.dataset.ldel || "");
    const idx = Number(el.dataset.lidx);
    return lots.find((x) => String(x.id) === id) || (Number.isInteger(idx) ? lots[idx] : null);
  };

  body.querySelector("#btnAddProm").onclick = () => openPromoterModal(ui, fin);
  body.querySelector("#btnAddLot").onclick = () => openLotModal(ui, fin);
  body.querySelector("#btnTicketsShotgun")?.addEventListener("click", () => openFinShotgunModal(proj, ui));

  body.querySelectorAll("[data-pact]").forEach((c) => {
    c.onchange = () => {
      const p = findPromoter(c);
      if (p) { p.active = c.checked; store.save(true); }
    };
  });
  body.querySelectorAll("[data-prate]").forEach((inp) => {
    inp.onchange = () => {
      const p = findPromoter(inp);
      if (p) { p.rate = parseFloat(inp.value) || 0; store.save(true); }
    };
  });
  body.querySelectorAll("[data-pedit]").forEach((b) => {
    b.onclick = () => {
      const p = findPromoter(b);
      if (p) openPromoterModal(ui, fin, p);
    };
  });
  body.querySelectorAll("[data-pdel]").forEach((b) => {
    b.onclick = () => {
      const p = findPromoter(b);
      if (!p) return;
      ui.confirmModal("Excluir Promoter?", `Remover "${p.name || "promoter"}"?`, () => {
        fin.promoters = fin.promoters.filter((x) => x !== p && String(x.id) !== String(p.id));
        store.save(true);
        ui.toast("Promoter excluído.");
      });
    };
  });

  const btnDelSel = body.querySelector("#btnDelSelectedLots");
  const selCountEl = body.querySelector("#selLotsCount");
  const syncBulkBtn = () => {
    if (!btnDelSel) return;
    btnDelSel.style.display = selectedLotIds.size > 0 ? "inline-flex" : "none";
    if (selCountEl) selCountEl.textContent = String(selectedLotIds.size);
  };

  body.querySelectorAll("[data-lsel]").forEach((cb) => {
    cb.onchange = () => {
      const id = String(cb.dataset.lsel || "");
      if (cb.checked) selectedLotIds.add(id);
      else selectedLotIds.delete(id);
      syncBulkBtn();
    };
  });

  btnDelSel?.addEventListener("click", () => {
    const count = selectedLotIds.size;
    if (!count) return;
    ui.confirmModal("Excluir Lotes Selecionados?", `Remover permanentemente ${count} lote(s) selecionado(s)?`, () => {
      fin.lots = fin.lots.filter((x) => !selectedLotIds.has(String(x.id)));
      store.save(true);
      ui.toast(`${count} lote(s) excluído(s).`);
    });
  });

  body.querySelector("#btnClearAllLots")?.addEventListener("click", () => {
    const count = fin.lots.length;
    if (!count) return;
    ui.confirmModal("Limpar Todos os Lotes?", `Remover todos os ${count} lote(s) de ingressos deste projeto?`, () => {
      fin.lots = [];
      store.save(true);
      ui.toast("Todos os lotes foram removidos.");
    });
  });

  body.querySelectorAll("[data-ledit]").forEach((b) => {
    b.onclick = () => {
      const l = findLot(b);
      if (l) openLotModal(ui, fin, l);
    };
  });
  body.querySelectorAll("[data-ldel]").forEach((b) => {
    b.onclick = () => {
      const l = findLot(b);
      if (!l) return;
      ui.confirmModal("Excluir Lote?", `Remover "${l.title || "lote"}"?`, () => {
        fin.lots = fin.lots.filter((x) => x !== l && String(x.id) !== String(l.id));
        store.save(true);
        ui.toast("Lote excluído.");
      });
    };
  });
}
