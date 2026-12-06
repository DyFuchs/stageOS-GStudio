import { store } from "../store.js";
import { esc, uid } from "../utils/helpers.js";
import { svgIcon } from "../utils/icons.js";
import { mountRichTextEditor, renderRichHtml } from "../utils/richtext.js";
import { openFloatingWindow, closeFloatingWindow } from "../utils/window-manager.js";
import { fetchShotgunEvents, syncShotgunToProject, parseShotgunSpreadsheetFile, applyShotgunImportToProject } from "../utils/shotgun.js";

const DEFAULT_CRM_CATEGORIES = [
  "Artista",
  "Fornecedor",
  "Local/Venue",
  "Patrocinador",
  "Imprensa",
  "Equipe",
  "Outro"
];

const DEFAULT_CRM_STATUSES = [
  "Lead",
  "Em negociação",
  "Confirmado",
  "Ativo",
  "Inativo"
];

let cSearch = "";
let cCat = "";
let cStatus = "";
let cOnlyVip = false;
let cView = "cards"; // "cards" | "list" | "table" | "pipeline"
const selectedCrmIds = new Set();

function renderFollowUpBadge(ymd) {
  if (!ymd) return "";
  const today = new Date().toISOString().slice(0, 10);
  if (ymd < today) return `<span class="followup-badge chip chip-danger" style="font-size:10px;" title="Follow-up atrasado">${svgIcon("clock", 10)} Atrasado: ${esc(ymd)}</span>`;
  if (ymd === today) return `<span class="followup-badge chip chip-warn" style="font-size:10px;" title="Follow-up hoje">${svgIcon("clock", 10)} Hoje</span>`;
  return `<span class="followup-badge chip" style="font-size:10px;" title="Próximo follow-up">${svgIcon("clock", 10)} ${esc(ymd)}</span>`;
}

export function setCrmSearchFilter(query) {
  cSearch = String(query ?? "");
  const inp = document.getElementById("crmSearch");
  if (inp && inp.value !== cSearch) {
    inp.value = cSearch;
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

function getUi(ui) {
  return ui && typeof ui.toast === "function" ? ui : window.stageUi;
}

function ensureCrmConfig(proj) {
  if (!proj) {
    return {
      categories: [...DEFAULT_CRM_CATEGORIES],
      statuses: [...DEFAULT_CRM_STATUSES]
    };
  }
  if (!proj.crmConfig || typeof proj.crmConfig !== "object") {
    proj.crmConfig = {
      categories: [...DEFAULT_CRM_CATEGORIES],
      statuses: [...DEFAULT_CRM_STATUSES]
    };
  }
  if (!Array.isArray(proj.crmConfig.categories) || !proj.crmConfig.categories.length) {
    proj.crmConfig.categories = [...DEFAULT_CRM_CATEGORIES];
  }
  if (!Array.isArray(proj.crmConfig.statuses) || !proj.crmConfig.statuses.length) {
    proj.crmConfig.statuses = [...DEFAULT_CRM_STATUSES];
  }
  return proj.crmConfig;
}

function getSelectOptions(configuredList, extras = []) {
  const seen = new Set();
  const out = [];
  for (const item of [...configuredList, ...extras]) {
    const val = String(item || "").trim();
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

function sanitizeExternalUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  if (/^(javascript|data|vbscript):/i.test(trimmed)) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed.replace(/^\/+/, "")}`;
}

function openExternalLink(url) {
  const full = sanitizeExternalUrl(url);
  if (!full) return;
  if (window.electronAPI?.openExternal) window.electronAPI.openExternal(full);
  else window.open(full, "_blank", "noopener,noreferrer");
}

function buildWhatsAppUrl(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return sanitizeExternalUrl(trimmed);
  const hadPlus = trimmed.startsWith("+");
  let digits = trimmed.replace(/\D/g, "");
  if (digits.length < 8) return "";
  if (!hadPlus && (digits.length === 10 || digits.length === 11) && !digits.startsWith("55")) {
    digits = "55" + digits;
  }
  return `https://wa.me/${digits}`;
}

function buildHandleUrl(raw, baseUrl, keepAt = false) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return sanitizeExternalUrl(trimmed);
  if (/^[a-z0-9.-]+\.[a-z]{2,}\//i.test(trimmed)) return sanitizeExternalUrl(trimmed);
  const clean = trimmed.replace(/^@+/, "");
  return `${baseUrl}${keepAt ? "@" : ""}${encodeURIComponent(clean)}`;
}

function htmlToPlainText(raw) {
  const str = String(raw || "");
  if (!str) return "";
  if (!/[<&]/.test(str)) return str;
  const div = document.createElement("div");
  div.innerHTML = str
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n");
  return (div.textContent || div.innerText || "").replace(/\n{3,}/g, "\n\n").trim();
}

function statusChipClass(status) {
  const s = String(status || "").toLowerCase();
  if (/(confirmad|ativ|aprovad|fechad|ok)/.test(s)) return "chip-cyan";
  if (/(negoci|or[çc]ament|propost|pendent|aguard)/.test(s)) return "chip-warn";
  if (/(lead|nov|convidad|contato)/.test(s)) return "chip-blue";
  if (/(inativ|cancel|recus|perdid)/.test(s)) return "chip-danger";
  return "chip-purple";
}

function getSocialSvg(kind) {
  switch (kind) {
    case "whatsapp":
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>`;
    case "instagram":
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/></svg>`;
    case "linkedin":
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-4 0v7h-4v-7a6 6 0 0 1 6-6z"/><rect x="2" y="9" width="4" height="12"/><circle cx="4" cy="4" r="2"/></svg>`;
    case "tiktok":
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 12a4 4 0 1 0 4 4V4a5 5 0 0 0 5 5"/></svg>`;
    case "twitter":
      return `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4l16 16"/><path d="M20 4L4 20"/></svg>`;
    case "youtube":
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="4"/><polygon points="10 9 15 12 10 15 10 9" fill="currentColor" stroke="none"/></svg>`;
    case "spotify":
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M8 14.5c2.5-.8 5.5-.6 8 .5"/><path d="M7.5 11.5c3-.9 6.5-.7 9.5.7"/><path d="M7 8.5c3.5-1 7.5-.8 11 .8"/></svg>`;
    case "website":
      return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`;
    default:
      return `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;
  }
}

function buildSocialActions(c) {
  const out = [];
  const soc = c?.socials || {};

  const waSource = soc.whatsapp || c?.phone || "";
  const waUrl = buildWhatsAppUrl(waSource);
  if (waUrl) {
    out.push({
      kind: "whatsapp",
      label: "WhatsApp",
      tooltip: `WhatsApp: ${waSource}`,
      url: waUrl,
      color: "#25D366"
    });
  }

  if (soc.instagram) {
    const u = buildHandleUrl(soc.instagram, "https://instagram.com/");
    if (u) out.push({ kind: "instagram", label: "Instagram", tooltip: `Instagram: ${soc.instagram}`, url: u, color: "#E1306C" });
  }
  if (soc.linkedin) {
    const u = buildHandleUrl(soc.linkedin, "https://linkedin.com/in/");
    if (u) out.push({ kind: "linkedin", label: "LinkedIn", tooltip: `LinkedIn: ${soc.linkedin}`, url: u, color: "#0A66C2" });
  }
  if (soc.tiktok) {
    const u = buildHandleUrl(soc.tiktok, "https://tiktok.com/", true);
    if (u) out.push({ kind: "tiktok", label: "TikTok", tooltip: `TikTok: ${soc.tiktok}`, url: u, color: "#25F4EE" });
  }
  if (soc.twitter) {
    const u = buildHandleUrl(soc.twitter, "https://x.com/");
    if (u) out.push({ kind: "twitter", label: "X / Twitter", tooltip: `X / Twitter: ${soc.twitter}`, url: u, color: "#cbd5e1" });
  }
  if (soc.youtube) {
    const u = buildHandleUrl(soc.youtube, "https://youtube.com/", true);
    if (u) out.push({ kind: "youtube", label: "YouTube", tooltip: `YouTube: ${soc.youtube}`, url: u, color: "#FF4444" });
  }
  if (soc.spotify) {
    const u = sanitizeExternalUrl(soc.spotify);
    if (u) out.push({ kind: "spotify", label: "Spotify / Mídia", tooltip: `Mídia: ${soc.spotify}`, url: u, color: "#1DB954" });
  }
  if (soc.website) {
    const u = sanitizeExternalUrl(soc.website);
    if (u) out.push({ kind: "website", label: "Site", tooltip: `Site: ${soc.website}`, url: u, color: "#38bdf8" });
  }
  (c?.links || []).forEach(lk => {
    const u = sanitizeExternalUrl(lk?.url);
    if (u) {
      const lbl = lk.label || "Link";
      out.push({ kind: "custom", label: lbl, tooltip: `${lbl}: ${u}`, url: u, color: "#a855f7" });
    }
  });

  return out;
}

function renderSocialBarHtml(c, { compact = false } = {}) {
  const actions = buildSocialActions(c);
  if (!actions.length) return "";
  const sz = compact ? 24 : 26;
  return `
    <div class="crm-social-bar" style="display:inline-flex;flex-wrap:wrap;align-items:center;gap:5px;">
      ${actions.map(act => `
        <button
          type="button"
          class="crm-social-btn"
          data-crm-url="${esc(act.url)}"
          title="${esc(act.tooltip)}"
          aria-label="${esc(act.tooltip)}"
          style="width:${sz}px;height:${sz}px;padding:0;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;cursor:pointer;border:1px solid ${act.color}44;background:${act.color}16;color:${act.color};transition:transform 0.14s ease,box-shadow 0.14s ease;"
        >${getSocialSvg(act.kind)}</button>
      `).join("")}
    </div>
  `;
}

function exportContactsVcard(contacts, filename, ui) {
  if (!contacts?.length) return ui.toast("Nenhum contato para exportar em vCard.");
  const escV = (s) => String(s || "").replace(/[\\,;]/g, m => "\\" + m).replace(/\r?\n/g, "\\n");
  const cards = contacts.map(c => {
    const lines = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      `FN:${escV(c.name)}`,
      `N:${escV(c.name)};;;;`
    ];
    if (c.company) lines.push(`ORG:${escV(c.company)}`);
    if (c.phone) lines.push(`TEL;TYPE=CELL:${String(c.phone).trim()}`);
    if (c.socials?.whatsapp && c.socials.whatsapp !== c.phone) lines.push(`TEL;TYPE=VOICE:${String(c.socials.whatsapp).trim()}`);
    if (c.email) lines.push(`EMAIL;TYPE=INTERNET:${String(c.email).trim()}`);
    if (c.socials?.website) lines.push(`URL:${String(c.socials.website).trim()}`);
    if (c.category) lines.push(`CATEGORIES:${escV(c.category)}`);
    const note = htmlToPlainText(c.notes || "");
    if (note) lines.push(`NOTE:${escV(note)}`);
    lines.push("END:VCARD");
    return lines.join("\r\n");
  }).join("\r\n");
  const blob = new Blob([cards], { type: "text/vcard;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  ui.toast(`${contacts.length} contato(s) exportado(s) em vCard (.vcf)!`);
}

// ==================== FLOATING CONTACT EDITOR WINDOW ====================
// Supports both openCrmModal(existing, ui) and openCrmModal(ui, existing)
export function openCrmModal(arg1 = null, arg2 = null) {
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
  if (!Array.isArray(proj.crm)) proj.crm = [];
  const cfg = ensureCrmConfig(proj);
  const isEdit = Boolean(existing);

  const state = {
    name: existing?.name || "",
    company: existing?.company || "",
    category: existing?.category || cfg.categories[0] || "Artista",
    status: existing?.status || cfg.statuses[0] || "Lead",
    rating: Math.max(1, Math.min(5, Number(existing?.rating || 5))),
    email: existing?.email || "",
    phone: existing?.phone || "",
    starred: Boolean(existing?.starred),
    nextFollowUp: existing?.nextFollowUp || "",
    notes: existing?.notes || "",
    tags: [...(existing?.tags || [])],
    interactions: structuredClone(existing?.interactions || []),
    socials: {
      whatsapp: existing?.socials?.whatsapp || "",
      instagram: existing?.socials?.instagram || "",
      linkedin: existing?.socials?.linkedin || "",
      tiktok: existing?.socials?.tiktok || "",
      twitter: existing?.socials?.twitter || "",
      youtube: existing?.socials?.youtube || "",
      spotify: existing?.socials?.spotify || "",
      website: existing?.socials?.website || ""
    },
    links: structuredClone(existing?.links || [])
  };

  const winId = isEdit ? `crm-${existing.id}` : `crm-new-${Date.now().toString(36)}`;

  openFloatingWindow({
    id: winId,
    kind: "crm",
    title: isEdit ? `Contato: ${state.name || "Sem nome"}` : "Novo Contato CRM",
    subtitle: isEdit ? `${state.category} • ${state.status}` : "CRM & Contatos",
    icon: "crm",
    width: 600,
    height: 590,
    minWidth: 400,
    minHeight: 380,
    renderBody: (body) => {
      const catOptions = getSelectOptions(cfg.categories, [state.category]);
      const statusOptions = getSelectOptions(cfg.statuses, [state.status]);
      const hasSocials = Object.values(state.socials).some(Boolean);
      const socialCount = state.links.length + Object.values(state.socials).filter(Boolean).length;

      body.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:10px;height:100%;">
          <div class="grid-2" style="gap:8px;">
            <div class="field">
              <label>Nome do Contato *</label>
              <input type="text" id="mCrmName" value="${esc(state.name)}" placeholder="Ex: DJ Convidado / Ana Silva" data-collab-id="crm-name-${esc(winId)}">
            </div>
            <div class="field">
              <label>Empresa / Organização</label>
              <input type="text" id="mCrmCompany" value="${esc(state.company)}" placeholder="Ex: Produtora XYZ / Venue" data-collab-id="crm-company-${esc(winId)}">
            </div>
          </div>

          <div class="meta-compact-grid" style="grid-template-columns:1fr 1fr auto;">
            <div class="field">
              <label>Categoria</label>
              <select id="mCrmCat">
                ${catOptions.map(c => `<option value="${esc(c)}" ${state.category === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
              </select>
            </div>
            <div class="field">
              <label>Status</label>
              <select id="mCrmStatus">
                ${statusOptions.map(s => `<option value="${esc(s)}" ${state.status === s ? "selected" : ""}>${esc(s)}</option>`).join("")}
              </select>
            </div>
            <div class="field">
              <label id="mCrmStarsLabel">Avaliação (${state.rating}/5)</label>
              <div class="star-picker" id="mCrmStars"></div>
            </div>
          </div>

          <div class="grid-2" style="gap:8px;align-items:end;">
            <div class="field">
              <label>Próximo Follow-up (Lembrete)</label>
              <input type="date" id="mCrmFollowUp" value="${esc(state.nextFollowUp)}">
            </div>
            <label style="display:flex;align-items:center;gap:7px;font-size:12.5px;cursor:pointer;padding:7px 10px;border:1px solid var(--border);border-radius:8px;">
              <input type="checkbox" id="mCrmStarred" ${state.starred ? "checked" : ""}> ${svgIcon("star", 13)} Marcar como Contato VIP / Favorito
            </label>
          </div>

          <div class="field">
            <label>Observações & Histórico (Rich Text & @menções)</label>
            <div id="mCrmNotesHost"></div>
          </div>

          <details class="crm-details" ${state.email || state.phone || state.socials.whatsapp ? "open" : ""}>
            <summary>${svgIcon("phone", 13)} Contato Direto (E-mail, Telefone & WhatsApp)</summary>
            <div class="grid-2" style="gap:8px;margin-bottom:8px;">
              <div class="field"><label>E-mail</label><input type="email" id="mCrmEmail" value="${esc(state.email)}" placeholder="contato@exemplo.com"></div>
              <div class="field"><label>Telefone</label><input type="text" id="mCrmPhone" value="${esc(state.phone)}" placeholder="(11) 99999-9999"></div>
            </div>
            <div class="field">
              <label>WhatsApp (Número ou link wa.me)</label>
              <input type="text" id="mSocWa" value="${esc(state.socials.whatsapp)}" placeholder="(11) 99999-9999 ou https://wa.me/55...">
            </div>
          </details>

          <details class="crm-details" ${hasSocials || state.links.length ? "open" : ""}>
            <summary id="mCrmSocSummary">${svgIcon("link", 13)} Redes Sociais & Links (${socialCount})</summary>
            <div class="grid-2" style="gap:8px;margin-bottom:8px;">
              <div class="field"><label>Instagram</label><input type="text" id="mSocIg" value="${esc(state.socials.instagram)}" placeholder="@perfil ou https://instagram.com/..."></div>
              <div class="field"><label>LinkedIn</label><input type="text" id="mSocLi" value="${esc(state.socials.linkedin)}" placeholder="https://linkedin.com/in/..."></div>
              <div class="field"><label>TikTok</label><input type="text" id="mSocTt" value="${esc(state.socials.tiktok)}" placeholder="@perfil ou https://tiktok.com/@..."></div>
              <div class="field"><label>X / Twitter</label><input type="text" id="mSocTw" value="${esc(state.socials.twitter)}" placeholder="@perfil ou https://x.com/..."></div>
              <div class="field"><label>YouTube</label><input type="text" id="mSocYt" value="${esc(state.socials.youtube)}" placeholder="@canal ou https://youtube.com/..."></div>
              <div class="field"><label>Site / Portfólio</label><input type="url" id="mSocWeb" value="${esc(state.socials.website)}" placeholder="https://..."></div>
              <div class="field" style="grid-column:1 / -1;"><label>Spotify / SoundCloud / Mídia</label><input type="url" id="mSocSp" value="${esc(state.socials.spotify)}" placeholder="https://open.spotify.com/..."></div>
            </div>

            <div class="section-micro" style="margin-top:8px;">
              <span>LINKS CUSTOMIZÁVEIS</span>
              <button type="button" class="micro-btn" id="btnAddCrmLink">+ Adicionar Link</button>
            </div>
            <div id="mCrmLinksWrap" style="display:flex;flex-direction:column;gap:6px;"></div>
          </details>

          <details class="crm-details" ${state.tags.length ? "open" : ""}>
            <summary id="mCrmTagsSummary">${svgIcon("tags", 13)} Tags (${state.tags.length})</summary>
            <div class="tag-box" id="mCrmTagBox"></div>
          </details>

          <details class="crm-details" ${state.interactions.length ? "open" : ""}>
            <summary id="mCrmIntSummary">${svgIcon("clock", 13)} Histórico de Interações (${state.interactions.length})</summary>
            <div style="display:grid;grid-template-columns:115px 125px minmax(0,1fr) auto;gap:6px;margin-bottom:8px;align-items:center;">
              <select id="mIntType" style="padding:5px 6px;font-size:12px;">
                <option value="WhatsApp">WhatsApp</option>
                <option value="Ligação">Ligação</option>
                <option value="Reunião">Reunião</option>
                <option value="E-mail">E-mail</option>
                <option value="Proposta">Proposta</option>
              </select>
              <input type="date" id="mIntDate" value="${new Date().toISOString().slice(0, 10)}" style="padding:5px 6px;font-size:12px;">
              <input type="text" id="mIntNote" placeholder="Resumo da interação..." style="padding:5px 8px;font-size:12px;">
              <button type="button" class="btn btn-sm btn-neon" id="mIntAdd">${svgIcon("plus", 12)}</button>
            </div>
            <div id="mCrmIntList" style="display:flex;flex-direction:column;gap:5px;max-height:150px;overflow-y:auto;"></div>
          </details>

          <div class="crm-quick-msg-bar" style="padding:8px 10px;border:1px solid var(--border);border-radius:9px;background:rgba(255,255,255,0.02);display:flex;flex-direction:column;gap:6px;">
            <div style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;">${svgIcon("send", 12)} Mensagens Rápidas (WhatsApp & E-mail)</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <select id="mCrmMsgTpl" style="flex:1;min-width:170px;padding:5px 7px;font-size:12px;">
                <option value="proposta">Proposta / Convite</option>
                <option value="confirmacao">Confirmação de Data</option>
                <option value="rider">Solicitar Rider / Docs</option>
                <option value="agradecimento">Agradecimento Pós-Evento</option>
              </select>
              <button type="button" class="btn btn-sm" id="mCrmSendWa" title="Enviar via WhatsApp">${svgIcon("phone", 12)} WhatsApp</button>
              <button type="button" class="btn btn-sm" id="mCrmSendMail" title="Enviar via E-mail">${svgIcon("mail", 12)} E-mail</button>
            </div>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:auto;padding-top:10px;border-top:1px solid var(--border);flex-wrap:wrap;">
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${isEdit ? `<button type="button" class="btn btn-sm btn-danger" id="mDelCrm">${svgIcon("trash", 13)} Excluir</button>` : ""}
              ${isEdit ? `<button type="button" class="btn btn-sm btn-ghost" id="mPinCrmFav" title="Fixar contato na Sidebar">${svgIcon("pin", 12)} Fixar na Sidebar</button>` : ""}
              ${isEdit ? `<button type="button" class="btn btn-sm btn-ghost" id="mExportVcfOne" title="Exportar contato como vCard (.vcf)">${svgIcon("download", 12)} .vcf</button>` : ""}
            </div>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn btn-ghost" id="mCancel">Cancelar</button>
              <button type="button" class="btn btn-neon" id="mSaveCrm">${isEdit ? "Salvar Alterações" : "Adicionar Contato"}</button>
            </div>
          </div>
        </div>
      `;

      // Mount Rich Text Editor once so sub-section updates never disrupt cursor/state
      const notesHost = body.querySelector("#mCrmNotesHost");
      mountRichTextEditor(notesHost, {
        value: state.notes,
        placeholder: "Detalhes de negociação, rider, cachê, condições, horários... Use @ para mencionar.",
        minHeight: 125,
        collabId: isEdit ? `crm-notes-${existing.id}` : "crm-notes-new",
        enableMentions: true,
        onChange: (html) => {
          state.notes = html;
        }
      });

      const updateSocSummary = () => {
        const count = state.links.filter(l => l.url?.trim()).length + Object.values(state.socials).filter(Boolean).length;
        const sumEl = body.querySelector("#mCrmSocSummary");
        if (sumEl) sumEl.innerHTML = `${svgIcon("link", 13)} Redes Sociais & Links (${count})`;
      };

      const renderStars = () => {
        const lbl = body.querySelector("#mCrmStarsLabel");
        if (lbl) lbl.textContent = `Avaliação (${state.rating}/5)`;
        const wrap = body.querySelector("#mCrmStars");
        if (!wrap) return;
        wrap.innerHTML = [1, 2, 3, 4, 5]
          .map(n => `<button type="button" class="star-btn ${n <= state.rating ? "on" : ""}" data-star="${n}" title="${n} estrela(s)">★</button>`)
          .join("");
        wrap.querySelectorAll("[data-star]").forEach(btn => {
          btn.onclick = () => {
            state.rating = Number(btn.dataset.star);
            renderStars();
          };
        });
      };

      const renderLinks = () => {
        const wrap = body.querySelector("#mCrmLinksWrap");
        if (!wrap) return;
        wrap.innerHTML = state.links.map((lk, idx) => `
          <div style="display:grid;grid-template-columns:minmax(95px,130px) minmax(0,1fr) auto;gap:6px;align-items:center;">
            <input type="text" data-lk-label="${idx}" value="${esc(lk.label)}" placeholder="Rótulo (ex: Rider)">
            <input type="url" data-lk-url="${idx}" value="${esc(lk.url)}" placeholder="https://...">
            <button type="button" class="icon-btn" style="width:28px;height:28px;font-size:11px;" data-lk-del="${idx}" title="Remover link">✕</button>
          </div>
        `).join("") || `<div style="font-size:11.5px;color:var(--muted);">Nenhum link extra adicionado.</div>`;

        wrap.querySelectorAll("[data-lk-label]").forEach(inp => {
          inp.oninput = (e) => { state.links[Number(inp.dataset.lkLabel)].label = e.target.value; };
        });
        wrap.querySelectorAll("[data-lk-url]").forEach(inp => {
          inp.oninput = (e) => { state.links[Number(inp.dataset.lkUrl)].url = e.target.value; updateSocSummary(); };
        });
        wrap.querySelectorAll("[data-lk-del]").forEach(btn => {
          btn.onclick = () => { state.links.splice(Number(btn.dataset.lkDel), 1); renderLinks(); updateSocSummary(); };
        });
      };

      const renderTags = () => {
        const sumEl = body.querySelector("#mCrmTagsSummary");
        if (sumEl) sumEl.innerHTML = `${svgIcon("tags", 13)} Tags (${state.tags.length})`;
        const box = body.querySelector("#mCrmTagBox");
        if (!box) return;
        box.innerHTML = `
          ${state.tags.map((tg, i) => `<span class="chip chip-purple">#${esc(tg)} <button type="button" class="tag-x" data-rm-ctag="${i}">✕</button></span>`).join("")}
          <input type="text" id="mCrmTagInp" placeholder="Digite e pressione Enter ou vírgula...">
        `;
        const tagInp = box.querySelector("#mCrmTagInp");
        const addTags = (val) => {
          val.split(",").map(x => x.trim().replace(/^#/, "")).filter(Boolean).forEach(v => {
            if (!state.tags.includes(v)) state.tags.push(v);
          });
          renderTags();
          const nextInp = body.querySelector("#mCrmTagInp");
          if (nextInp) nextInp.focus();
        };
        tagInp.onkeydown = (e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            if (tagInp.value.trim()) addTags(tagInp.value);
          }
        };
        box.querySelectorAll("[data-rm-ctag]").forEach(btn => {
          btn.onclick = () => { state.tags.splice(Number(btn.dataset.rmCtag), 1); renderTags(); };
        });
      };

      const renderInteractions = () => {
        const sum = body.querySelector("#mCrmIntSummary");
        if (sum) sum.innerHTML = `${svgIcon("clock", 13)} Histórico de Interações (${state.interactions.length})`;
        const listEl = body.querySelector("#mCrmIntList");
        if (!listEl) return;
        listEl.innerHTML = state.interactions.length ? state.interactions.map((it, i) => `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 8px;border:1px solid var(--border);border-radius:7px;font-size:12px;">
            <div style="min-width:0;flex:1;">
              <span class="chip chip-blue" style="font-size:10px;margin-right:4px;">${esc(it.type)}</span>
              <span class="mono" style="font-size:10.5px;color:var(--muted);margin-right:6px;">${esc(it.date)}</span>
              <span>${esc(it.note)}</span>
            </div>
            <button type="button" class="icon-btn" style="width:22px;height:22px;font-size:10px;" data-rm-int="${i}" title="Remover">✕</button>
          </div>
        `).join("") : `<div style="font-size:11.5px;color:var(--muted);">Nenhuma interação registrada ainda.</div>`;
        listEl.querySelectorAll("[data-rm-int]").forEach(btn => {
          btn.onclick = () => { state.interactions.splice(Number(btn.dataset.rmInt), 1); renderInteractions(); };
        });
      };

      renderStars();
      renderLinks();
      renderTags();
      renderInteractions();

      body.querySelector("#mIntAdd").onclick = () => {
        const note = body.querySelector("#mIntNote").value.trim();
        if (!note) return ui.toast("Descreva a interação.");
        state.interactions.unshift({
          id: uid("int-"),
          type: body.querySelector("#mIntType").value || "WhatsApp",
          date: body.querySelector("#mIntDate").value || new Date().toISOString().slice(0, 10),
          note
        });
        body.querySelector("#mIntNote").value = "";
        renderInteractions();
      };

      body.querySelector("#mCrmName").oninput = (e) => { state.name = e.target.value; };
      body.querySelector("#mCrmCompany").oninput = (e) => { state.company = e.target.value; };
      body.querySelector("#mCrmCat").onchange = (e) => { state.category = e.target.value; };
      body.querySelector("#mCrmStatus").onchange = (e) => { state.status = e.target.value; };
      body.querySelector("#mCrmEmail").oninput = (e) => { state.email = e.target.value; };
      body.querySelector("#mCrmPhone").oninput = (e) => { state.phone = e.target.value; };
      body.querySelector("#mCrmFollowUp").onchange = (e) => { state.nextFollowUp = e.target.value; };
      body.querySelector("#mCrmStarred").onchange = (e) => { state.starred = e.target.checked; };
      body.querySelector("#mSocWa").oninput = (e) => { state.socials.whatsapp = e.target.value; updateSocSummary(); };
      body.querySelector("#mSocIg").oninput = (e) => { state.socials.instagram = e.target.value; updateSocSummary(); };
      body.querySelector("#mSocLi").oninput = (e) => { state.socials.linkedin = e.target.value; updateSocSummary(); };
      body.querySelector("#mSocTt").oninput = (e) => { state.socials.tiktok = e.target.value; updateSocSummary(); };
      body.querySelector("#mSocTw").oninput = (e) => { state.socials.twitter = e.target.value; updateSocSummary(); };
      body.querySelector("#mSocYt").oninput = (e) => { state.socials.youtube = e.target.value; updateSocSummary(); };
      body.querySelector("#mSocWeb").oninput = (e) => { state.socials.website = e.target.value; updateSocSummary(); };
      body.querySelector("#mSocSp").oninput = (e) => { state.socials.spotify = e.target.value; updateSocSummary(); };
      body.querySelector("#btnAddCrmLink").onclick = () => { state.links.push({ label: "", url: "" }); renderLinks(); };

      body.querySelector("#mCancel").onclick = () => closeFloatingWindow(winId);

      const buildQuickMsg = () => {
        const kind = body.querySelector("#mCrmMsgTpl")?.value || "proposta";
        const presets = {
          proposta: {
            subj: `Convite / Proposta — {{projeto}}`,
            body: `Olá {{nome}}! Tudo bem? Estamos organizando o evento {{projeto}} ({{data}} em {{cidade}}) e gostaríamos de conversar sobre uma proposta de participação/parceria. Podemos falar?`
          },
          confirmacao: {
            subj: `Confirmação de Data — {{projeto}}`,
            body: `Olá {{nome}}! Passando para confirmar sua presença/entrega no {{projeto}} no dia {{data}} ({{cidade}}). Qualquer ajuste nos avise!`
          },
          rider: {
            subj: `Solicitação de Rider / Documentos — {{projeto}}`,
            body: `Olá {{nome}}! Para fecharmos a pré-produção do {{projeto}} ({{data}}), poderia nos enviar seu rider técnico/hospitalidade e documentos atualizados? Obrigado!`
          },
          agradecimento: {
            subj: `Obrigado! — {{projeto}}`,
            body: `Olá {{nome}}! Muito obrigado pela parceria no {{projeto}}! Foi incrível trabalhar com você. Em breve enviamos fotos e o fechamento.`
          }
        };
        const tpl = presets[kind] || presets.proposta;
        const fill = (s) => s
          .replace(/\{\{nome\}\}/g, state.name.trim() || "parceiro(a)")
          .replace(/\{\{projeto\}\}/g, proj.name || "nosso evento")
          .replace(/\{\{data\}\}/g, proj.date || "em breve")
          .replace(/\{\{cidade\}\}/g, proj.city || "a definir");
        return { subj: fill(tpl.subj), text: fill(tpl.body) };
      };

      body.querySelector("#mCrmSendWa").onclick = () => {
        const waBase = buildWhatsAppUrl(state.socials.whatsapp || state.phone);
        if (!waBase) return ui.toast("Informe um telefone ou WhatsApp para enviar.");
        const { text } = buildQuickMsg();
        openExternalLink(`${waBase}?text=${encodeURIComponent(text)}`);
      };

      body.querySelector("#mCrmSendMail").onclick = () => {
        const email = state.email.trim();
        if (!email) return ui.toast("Informe um e-mail para enviar.");
        const { subj, text } = buildQuickMsg();
        const mailto = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subj)}&body=${encodeURIComponent(text)}`;
        window.open(mailto, "_blank");
      };

      const delBtn = body.querySelector("#mDelCrm");
      if (isEdit) {
        body.querySelector("#mPinCrmFav")?.addEventListener("click", () => {
          const added = store.toggleSidebarFavorite(proj, {
            key: `crm:${existing.id}`,
            kind: "crm",
            id: existing.id,
            title: existing.name,
            moduleId: "crm",
            icon: "crm"
          });
          ui.toast(added ? `"${existing.name}" fixado na sidebar!` : `"${existing.name}" removido dos favoritos.`);
        });
        body.querySelector("#mExportVcfOne")?.addEventListener("click", () => {
          exportContactsVcard([existing], `${String(existing.name || "contato").replace(/[^\w\-]+/g, "_")}.vcf`, ui);
        });
      }
      if (delBtn && isEdit) {
        delBtn.onclick = () => {
          ui.confirmModal("Mover Contato para Lixeira?", `Deseja mover "${existing.name || "este contato"}" para a lixeira (30 dias)?`, () => {
            store.pushUndoSnapshot(`Excluir contato ${existing.name || ""}`);
            store.moveToTrash("crm", existing, existing.name || "Contato");
            proj.crm = (proj.crm || []).filter(x => x.id !== existing.id);
            store.save(true);
            closeFloatingWindow(winId);
            if (typeof ui.toastUndo === "function") ui.toastUndo(`Contato "${existing.name || ""}" movido para a lixeira.`);
            else ui.toast("Contato movido para a lixeira.");
          });
        };
      }

      body.querySelector("#mSaveCrm").onclick = () => {
        const pendingTag = body.querySelector("#mCrmTagInp")?.value?.trim();
        if (pendingTag) {
          pendingTag.split(",").map(x => x.trim().replace(/^#/, "")).filter(Boolean).forEach(v => {
            if (!state.tags.includes(v)) state.tags.push(v);
          });
        }
        const name = state.name.trim();
        if (!name) return ui.toast("Informe o nome do contato.");

        const data = {
          name,
          company: state.company.trim(),
          category: state.category,
          status: state.status,
          rating: state.rating,
          email: state.email.trim(),
          phone: state.phone.trim(),
          starred: Boolean(state.starred),
          nextFollowUp: String(state.nextFollowUp || "").trim(),
          notes: String(state.notes || "").trim(),
          tags: [...new Set(state.tags)],
          interactions: state.interactions,
          socials: {
            whatsapp: state.socials.whatsapp.trim(),
            instagram: state.socials.instagram.trim(),
            linkedin: state.socials.linkedin.trim(),
            tiktok: state.socials.tiktok.trim(),
            twitter: state.socials.twitter.trim(),
            youtube: state.socials.youtube.trim(),
            spotify: state.socials.spotify.trim(),
            website: state.socials.website.trim()
          },
          links: state.links
            .filter(l => l.url && l.url.trim())
            .map(l => ({ label: (l.label || "").trim() || "Link", url: l.url.trim() }))
        };

        if (isEdit) {
          Object.assign(existing, data);
        } else {
          proj.crm.unshift({ id: "C" + Date.now().toString(36), ...data });
        }

        store.save(true);
        closeFloatingWindow(winId);
        ui.toast(isEdit ? "Contato atualizado!" : "Contato salvo no CRM!");
      };

      const nameInp = body.querySelector("#mCrmName");
      if (nameInp && !isEdit) setTimeout(() => nameInp.focus(), 40);
    },
    onClose: () => {}
  });
}

// ==================== CRM SETTINGS MODAL (CATEGORIES & STATUSES) ====================
function openCrmSettingsModal(ui) {
  ui = getUi(ui);
  const proj = store.getActiveProject();
  if (!proj) return;
  const cfg = ensureCrmConfig(proj);

  let categories = [...cfg.categories];
  let statuses = [...cfg.statuses];
  let cascadeRename = true;

  const commit = (silentToast = false) => {
    proj.crmConfig = {
      categories: categories.filter(Boolean),
      statuses: statuses.filter(Boolean)
    };
    if (cCat && !proj.crmConfig.categories.includes(cCat)) cCat = "";
    if (cStatus && !proj.crmConfig.statuses.includes(cStatus)) cStatus = "";
    store.save(true);
    if (!silentToast) ui.toast("Configurações do CRM atualizadas!");
  };

  const renderSection = (kind, title, items, placeholder) => `
    <div style="border:1px solid var(--border);border-radius:11px;padding:12px;background:rgba(255,255,255,0.02);display:flex;flex-direction:column;gap:8px;">
      <div class="section-micro" style="margin-bottom:2px;">
        <span>${esc(title)} (${items.length})</span>
      </div>
      <div style="display:flex;gap:6px;">
        <input type="text" data-cfg-add-inp="${kind}" placeholder="${esc(placeholder)}" style="flex:1;min-width:0;">
        <button type="button" class="btn btn-sm btn-neon" data-cfg-add-btn="${kind}">+ Adicionar</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:5px;max-height:220px;overflow-y:auto;padding-right:2px;">
        ${items.map((val, idx) => `
          <div style="display:flex;align-items:center;gap:5px;">
            <input type="text" data-cfg-edit="${kind}" data-idx="${idx}" value="${esc(val)}" style="flex:1;min-width:0;padding:5px 8px;font-size:12.5px;">
            <button type="button" class="icon-btn" style="width:26px;height:26px;font-size:10px;" data-cfg-up="${kind}" data-idx="${idx}" ${idx === 0 ? "disabled" : ""} title="Subir">▲</button>
            <button type="button" class="icon-btn" style="width:26px;height:26px;font-size:10px;" data-cfg-dn="${kind}" data-idx="${idx}" ${idx === items.length - 1 ? "disabled" : ""} title="Descer">▼</button>
            <button type="button" class="icon-btn" style="width:26px;height:26px;font-size:11px;color:var(--danger);" data-cfg-del="${kind}" data-idx="${idx}" title="Remover">✕</button>
          </div>
        `).join("")}
      </div>
    </div>
  `;

  const renderModalBody = (body) => {
    body.innerHTML = `
      <div class="info-banner" style="font-size:12px;">
        Personalize as <strong>Categorias</strong> e <strong>Status</strong> deste projeto. As alterações atualizam filtros e formulários imediatamente e sincronizam com a equipe.
      </div>
      <div class="grid-2" style="gap:12px;">
        ${renderSection("cat", "Categorias do CRM", categories, "Nova categoria (ex: Produtora)")}
        ${renderSection("status", "Status do CRM", statuses, "Novo status (ex: Contrato Enviado)")}
      </div>
      <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--muted);cursor:pointer;">
        <input type="checkbox" id="chkCrmCascade" ${cascadeRename ? "checked" : ""}>
        Atualizar contatos existentes ao renomear uma categoria ou status
      </label>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:4px;">
        <button type="button" class="btn btn-sm btn-ghost" id="btnCrmCfgReset">↺ Restaurar Padrões</button>
        <button type="button" class="btn btn-neon" id="btnCrmCfgClose">Concluir</button>
      </div>
    `;

    body.querySelector("#chkCrmCascade").onchange = (e) => { cascadeRename = e.target.checked; };

    const getArr = (kind) => (kind === "cat" ? categories : statuses);
    const addItem = (kind) => {
      const inp = body.querySelector(`[data-cfg-add-inp="${kind}"]`);
      const val = inp?.value?.trim();
      if (!val) return;
      const arr = getArr(kind);
      if (arr.some(x => x.toLowerCase() === val.toLowerCase())) {
        ui.toast("Este item já existe.");
        return;
      }
      arr.push(val);
      commit(true);
      renderModalBody(body);
    };

    body.querySelectorAll("[data-cfg-add-btn]").forEach(btn => {
      btn.onclick = () => addItem(btn.dataset.cfgAddBtn);
    });
    body.querySelectorAll("[data-cfg-add-inp]").forEach(inp => {
      inp.onkeydown = (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          addItem(inp.dataset.cfgAddInp);
        }
      };
    });

    body.querySelectorAll("[data-cfg-edit]").forEach(inp => {
      inp.onchange = () => {
        const kind = inp.dataset.cfgEdit;
        const idx = Number(inp.dataset.idx);
        const arr = getArr(kind);
        const oldVal = arr[idx];
        const nextVal = inp.value.trim();
        if (!nextVal) {
          inp.value = oldVal;
          return;
        }
        if (nextVal === oldVal) return;
        if (arr.some((x, i) => i !== idx && x.toLowerCase() === nextVal.toLowerCase())) {
          ui.toast("Já existe um item com esse nome.");
          inp.value = oldVal;
          return;
        }
        arr[idx] = nextVal;
        if (cascadeRename && Array.isArray(proj.crm)) {
          const field = kind === "cat" ? "category" : "status";
          proj.crm.forEach(c => {
            if (c[field] === oldVal) c[field] = nextVal;
          });
        }
        commit(true);
      };
    });

    body.querySelectorAll("[data-cfg-up]").forEach(btn => {
      btn.onclick = () => {
        const kind = btn.dataset.cfgUp;
        const idx = Number(btn.dataset.idx);
        const arr = getArr(kind);
        if (idx <= 0) return;
        [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
        commit(true);
        renderModalBody(body);
      };
    });

    body.querySelectorAll("[data-cfg-dn]").forEach(btn => {
      btn.onclick = () => {
        const kind = btn.dataset.cfgDn;
        const idx = Number(btn.dataset.idx);
        const arr = getArr(kind);
        if (idx >= arr.length - 1) return;
        [arr[idx + 1], arr[idx]] = [arr[idx], arr[idx + 1]];
        commit(true);
        renderModalBody(body);
      };
    });

    body.querySelectorAll("[data-cfg-del]").forEach(btn => {
      btn.onclick = () => {
        const kind = btn.dataset.cfgDel;
        const idx = Number(btn.dataset.idx);
        const arr = getArr(kind);
        if (arr.length <= 1) {
          ui.toast("Mantenha pelo menos 1 item configurado.");
          return;
        }
        arr.splice(idx, 1);
        commit(true);
        renderModalBody(body);
      };
    });

    body.querySelector("#btnCrmCfgReset").onclick = () => {
      categories = [...DEFAULT_CRM_CATEGORIES];
      statuses = [...DEFAULT_CRM_STATUSES];
      commit(false);
      renderModalBody(body);
    };

    body.querySelector("#btnCrmCfgClose").onclick = () => {
      commit(false);
      ui.closeModal();
    };
  };

  ui.openModal("Categorias & Status do CRM", "", renderModalBody);
}

// ==================== CSV / TSV / EXCEL (.XLSX / .XML) EXPORT & IMPORT ====================
function exportCrmCsv(proj, ui, subset = null) {
  ui = getUi(ui);
  const contacts = Array.isArray(subset) ? subset : (proj.crm || []);
  if (!contacts.length) {
    ui.toast("Nenhum contato no CRM para exportar.");
    return;
  }

  const header = [
    "Nome",
    "Categoria",
    "Status",
    "Empresa",
    "Telefone",
    "WhatsApp",
    "Email",
    "Avaliação",
    "Instagram",
    "LinkedIn",
    "Site",
    "Tags",
    "Observações"
  ];

  const rows = [header];
  contacts.forEach(c => {
    const soc = c.socials || {};
    rows.push([
      c.name || "",
      c.category || "",
      c.status || "",
      c.company || "",
      c.phone || "",
      soc.whatsapp || "",
      c.email || "",
      Number(c.rating || 5),
      soc.instagram || "",
      soc.linkedin || "",
      soc.website || "",
      (c.tags || []).join(", "),
      htmlToPlainText(c.notes || "")
    ]);
  });

  const csvCell = (val) => `"${String(val ?? "").replace(/"/g, '""')}"`;
  const csvContent = "\uFEFF" + rows.map(r => r.map(csvCell).join(";")).join("\r\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const safeName = String(proj.name || "stageos").replace(/[^\w\-]+/g, "_");
  a.href = url;
  a.download = `${safeName}_crm_contatos.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  ui.toast(`${contacts.length} contato(s) exportado(s) para CSV (Excel)!`);
}

function detectDelimiter(text) {
  const firstLines = text.split(/\r?\n/).filter(l => l.trim()).slice(0, 5);
  const sample = firstLines[0] || "";
  const counts = { "\t": 0, ";": 0, ",": 0 };
  let inQuotes = false;
  for (let i = 0; i < sample.length; i++) {
    const ch = sample[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && counts[ch] !== undefined) counts[ch]++;
  }
  if (counts["\t"] > 0 && counts["\t"] >= counts[";"] && counts["\t"] >= counts[","]) return "\t";
  if (counts[";"] >= counts[","] && counts[";"] > 0) return ";";
  return ",";
}

function parseDelimitedText(rawText) {
  const text = String(rawText || "").replace(/^\uFEFF/, "");
  const delimiter = detectDelimiter(text);
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field.trim());
      if (row.some(cell => cell !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some(cell => cell !== "")) rows.push(row);

  const delimLabel = delimiter === "\t" ? "TAB (TSV)" : (delimiter === ";" ? "Ponto-e-vírgula (;)" : "Vírgula (,)");
  return { rows, formatLabel: `CSV/TSV • ${delimLabel}` };
}

function parseSpreadsheetXmlOrHtml(rawText) {
  const text = String(rawText || "").replace(/^\uFEFF/, "").trim();
  const parser = new DOMParser();

  // Excel 2003 SpreadsheetML (.xml / .xls)
  if (/<\s*(?:ss:)?Workbook\b|<\s*Worksheet\b/i.test(text)) {
    const doc = parser.parseFromString(text, "application/xml");
    const xmlRows = Array.from(doc.getElementsByTagName("*")).filter(el => el.localName === "Row");
    const rows = [];
    for (const rEl of xmlRows) {
      const cells = Array.from(rEl.children).filter(el => el.localName === "Cell");
      const out = [];
      let colIdx = 0;
      for (const cEl of cells) {
        const idxAttr = cEl.getAttribute("ss:Index") || cEl.getAttribute("Index");
        if (idxAttr) colIdx = Math.max(0, parseInt(idxAttr, 10) - 1);
        const dataEl = Array.from(cEl.children).find(el => el.localName === "Data");
        out[colIdx] = (dataEl ? dataEl.textContent : cEl.textContent || "").trim();
        colIdx++;
      }
      if (out.some(v => v)) rows.push(out);
    }
    return { rows, formatLabel: "Excel XML (SpreadsheetML)" };
  }

  // HTML table saved as .xls
  if (/<table[\s>]/i.test(text)) {
    const doc = parser.parseFromString(text, "text/html");
    const trs = Array.from(doc.querySelectorAll("tr"));
    const rows = [];
    for (const tr of trs) {
      const cells = Array.from(tr.querySelectorAll("th, td")).map(td => (td.textContent || "").trim());
      if (cells.some(Boolean)) rows.push(cells);
    }
    return { rows, formatLabel: "Planilha HTML (.xls)" };
  }

  return null;
}

function colLettersToIndex(ref) {
  const m = String(ref || "").match(/^([A-Z]+)/i);
  if (!m) return -1;
  const letters = m[1].toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

async function inflateRawBytes(bytes) {
  if (typeof DecompressionStream !== "function") {
    throw new Error("Navegador não suporta DecompressionStream para .xlsx. Converta para CSV.");
  }
  const ds = new DecompressionStream("deflate-raw");
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

async function extractZipEntries(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const decoder = new TextDecoder("utf-8");

  // Locate End of Central Directory (PK\x05\x06) scanning backwards
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("Arquivo ZIP/.xlsx inválido (cabeçalho central não encontrado).");

  const entryCount = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  const entries = new Map();

  for (let i = 0; i < entryCount; i++) {
    if (cdOffset + 46 > bytes.length || view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localOffset = view.getUint32(cdOffset + 42, true);
    const name = decoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    entries.set(name, { method, compSize, localOffset });
  }

  const readEntryText = async (name) => {
    const meta = entries.get(name);
    if (!meta) return null;
    const lo = meta.localOffset;
    if (lo + 30 > bytes.length || view.getUint32(lo, true) !== 0x04034b50) return null;
    const localNameLen = view.getUint16(lo + 26, true);
    const localExtraLen = view.getUint16(lo + 28, true);
    const dataStart = lo + 30 + localNameLen + localExtraLen;
    const compBytes = bytes.subarray(dataStart, dataStart + meta.compSize);
    let plainBytes;
    if (meta.method === 0) {
      plainBytes = compBytes;
    } else if (meta.method === 8) {
      plainBytes = await inflateRawBytes(compBytes);
    } else {
      throw new Error(`Método ZIP não suportado (${meta.method}).`);
    }
    return decoder.decode(plainBytes);
  };

  return { names: Array.from(entries.keys()), readEntryText };
}

async function parseXlsxBuffer(arrayBuffer) {
  const zip = await extractZipEntries(arrayBuffer);
  const parser = new DOMParser();

  // Shared strings table
  const sharedStrings = [];
  const ssXml = await zip.readEntryText("xl/sharedStrings.xml");
  if (ssXml) {
    const ssDoc = parser.parseFromString(ssXml, "application/xml");
    const siNodes = Array.from(ssDoc.getElementsByTagName("*")).filter(el => el.localName === "si");
    for (const si of siNodes) {
      const tNodes = Array.from(si.getElementsByTagName("*")).filter(el => el.localName === "t");
      sharedStrings.push(tNodes.map(t => t.textContent || "").join(""));
    }
  }

  // First worksheet
  const sheetNames = zip.names
    .filter(n => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!sheetNames.length) {
    throw new Error("Nenhuma planilha encontrada dentro do arquivo .xlsx.");
  }

  const sheetXml = await zip.readEntryText(sheetNames[0]);
  const sheetDoc = parser.parseFromString(sheetXml, "application/xml");
  const rowNodes = Array.from(sheetDoc.getElementsByTagName("*")).filter(el => el.localName === "row");

  const rows = [];
  for (const rEl of rowNodes) {
    const cNodes = Array.from(rEl.children).filter(el => el.localName === "c");
    const out = [];
    let fallbackIdx = 0;
    for (const cEl of cNodes) {
      const ref = cEl.getAttribute("r");
      const colIdx = ref ? colLettersToIndex(ref) : fallbackIdx;
      const targetIdx = colIdx >= 0 ? colIdx : fallbackIdx;
      fallbackIdx = targetIdx + 1;

      const cellType = cEl.getAttribute("t") || "";
      let val = "";
      if (cellType === "inlineStr") {
        const tNodes = Array.from(cEl.getElementsByTagName("*")).filter(el => el.localName === "t");
        val = tNodes.map(t => t.textContent || "").join("");
      } else {
        const vEl = Array.from(cEl.children).find(el => el.localName === "v");
        const rawV = vEl ? (vEl.textContent || "") : "";
        if (cellType === "s") {
          const sIdx = parseInt(rawV, 10);
          val = sharedStrings[sIdx] ?? "";
        } else if (cellType === "b") {
          val = rawV === "1" ? "Sim" : "Não";
        } else {
          val = rawV;
        }
      }
      out[targetIdx] = String(val || "").trim();
    }
    if (out.some(Boolean)) rows.push(out);
  }

  return { rows, formatLabel: "Excel (.xlsx)" };
}

function normalizeHeaderKey(h) {
  return String(h || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const HEADER_ALIAS_MAP = {
  name: ["nome", "name", "contato", "contact", "nome completo", "full name", "artista", "fornecedor", "razao social", "cliente"],
  company: ["empresa", "company", "organizacao", "organization", "agencia", "agency", "produtora", "banda", "marca", "org"],
  category: ["categoria", "category", "tipo", "type", "grupo", "group", "segmento", "area"],
  status: ["status", "situacao", "estagio", "stage", "estado", "fase", "pipeline"],
  phone: ["telefone", "phone", "tel", "fone", "celular", "mobile", "numero", "phone number"],
  whatsapp: ["whatsapp", "zap", "wpp", "wa", "whats"],
  email: ["email", "e mail", "mail", "correio", "e-mail"],
  rating: ["avaliacao", "nota", "rating", "estrelas", "stars", "score"],
  instagram: ["instagram", "insta", "ig"],
  linkedin: ["linkedin", "li"],
  tiktok: ["tiktok", "tik tok", "tt"],
  twitter: ["twitter", "x", "x twitter"],
  youtube: ["youtube", "yt"],
  spotify: ["spotify", "soundcloud", "midia", "media"],
  website: ["site", "website", "web", "url", "portfolio", "pagina", "homepage"],
  tags: ["tags", "tag", "etiqueta", "etiquetas", "labels", "palavras chave"],
  notes: ["observacoes", "observacao", "notas", "notes", "obs", "comentarios", "detalhes", "historico", "descricao", "description"]
};

function mapRowsToContacts(rows, cfg) {
  if (!Array.isArray(rows) || rows.length < 2) return { contacts: [], mappedFields: [] };
  const rawHeaders = rows[0].map(h => String(h || "").trim());
  const colToField = [];
  const mappedFields = new Set();

  rawHeaders.forEach((h, idx) => {
    const norm = normalizeHeaderKey(h);
    let matched = null;
    for (const [field, aliases] of Object.entries(HEADER_ALIAS_MAP)) {
      if (aliases.includes(norm)) {
        matched = field;
        break;
      }
    }
    if (!matched) {
      for (const [field, aliases] of Object.entries(HEADER_ALIAS_MAP)) {
        if (aliases.some(al => al.length >= 3 && norm.includes(al))) {
          matched = field;
          break;
        }
      }
    }
    colToField[idx] = matched;
    if (matched) mappedFields.add(matched);
  });

  // Fallback: if no column matched "name", treat column 0 as name
  if (!mappedFields.has("name")) {
    colToField[0] = "name";
    mappedFields.add("name");
  }

  const defaultCat = cfg.categories[0] || "Artista";
  const defaultStatus = cfg.statuses[0] || "Lead";
  const contacts = [];

  for (let r = 1; r < rows.length; r++) {
    const line = rows[r] || [];
    const rec = {
      name: "",
      company: "",
      category: "",
      status: "",
      phone: "",
      email: "",
      rating: 5,
      notes: "",
      tags: [],
      socials: {
        whatsapp: "",
        instagram: "",
        linkedin: "",
        tiktok: "",
        twitter: "",
        youtube: "",
        spotify: "",
        website: ""
      },
      links: []
    };

    line.forEach((cellVal, idx) => {
      const val = String(cellVal || "").trim();
      if (!val) return;
      const field = colToField[idx];
      if (!field) return;

      if (field === "rating") {
        const num = parseFloat(val.replace(",", "."));
        if (!isNaN(num)) rec.rating = Math.max(1, Math.min(5, Math.round(num)));
      } else if (field === "tags") {
        rec.tags = [...new Set(val.split(/[,;|]/).map(t => t.trim().replace(/^#/, "")).filter(Boolean))];
      } else if (["whatsapp", "instagram", "linkedin", "tiktok", "twitter", "youtube", "spotify", "website"].includes(field)) {
        rec.socials[field] = val;
      } else {
        rec[field] = val;
      }
    });

    if (!rec.name && rec.company) rec.name = rec.company;
    if (!rec.name && rec.email) rec.name = rec.email.split("@")[0];
    if (!rec.name) continue;

    rec.category = rec.category || defaultCat;
    rec.status = rec.status || defaultStatus;
    contacts.push(rec);
  }

  return { contacts, mappedFields: Array.from(mappedFields) };
}

async function parseContactsFile(file, cfg) {
  const nameLower = String(file.name || "").toLowerCase();
  const buf = await file.arrayBuffer();
  const u8 = new Uint8Array(buf);

  // Check ZIP magic header PK\x03\x04 for .xlsx
  const isZip = u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4b && u8[2] === 0x03 && u8[3] === 0x04;
  if (isZip || nameLower.endsWith(".xlsx")) {
    const parsed = await parseXlsxBuffer(buf);
    return { ...parsed, ...mapRowsToContacts(parsed.rows, cfg) };
  }

  // Detect legacy binary OLE2 .xls (D0 CF 11 E0)
  const isOle2 = u8.length >= 4 && u8[0] === 0xd0 && u8[1] === 0xcf && u8[2] === 0x11 && u8[3] === 0xe0;
  if (isOle2) {
    throw new Error("Arquivo .xls binário legado (Excel 97-2003). Salve como .xlsx ou .csv no Excel para importar.");
  }

  // Decode text (UTF-8 with Windows-1252 fallback if replacement characters appear)
  let text = new TextDecoder("utf-8").decode(u8);
  if (text.includes("\uFFFD")) {
    try {
      text = new TextDecoder("windows-1252").decode(u8);
    } catch { /* keep utf-8 */ }
  }

  const xmlOrHtml = parseSpreadsheetXmlOrHtml(text);
  if (xmlOrHtml && xmlOrHtml.rows.length) {
    return { ...xmlOrHtml, ...mapRowsToContacts(xmlOrHtml.rows, cfg) };
  }

  const delimited = parseDelimitedText(text);
  return { ...delimited, ...mapRowsToContacts(delimited.rows, cfg) };
}

function openCrmImportModal(ui) {
  ui = getUi(ui);
  const proj = store.getActiveProject();
  if (!proj) return;
  const cfg = ensureCrmConfig(proj);

  let parsedResult = null;
  let parseError = "";
  let mergeMode = "merge"; // "merge" | "append"
  let addNewConfigs = true;

  const renderImportBody = (body) => {
    body.innerHTML = `
      <div class="info-banner" style="font-size:12px;">
        Importe contatos de arquivos <strong>.csv</strong>, <strong>.tsv</strong>, <strong>.xlsx</strong> (Excel) ou <strong>.xls / .xml</strong> (SpreadsheetML). Cabeçalhos em Português ou Inglês são mapeados automaticamente.
      </div>

      <div class="field">
        <label>Selecionar Arquivo</label>
        <input type="file" id="crmImportFile" accept=".csv,.tsv,.txt,.xlsx,.xls,.xml" style="padding:8px;cursor:pointer;">
      </div>

      ${parseError ? `<div style="color:var(--danger);font-size:12.5px;padding:8px 10px;border:1px solid rgba(251,113,133,0.4);border-radius:8px;background:rgba(251,113,133,0.08);">✕ ${esc(parseError)}</div>` : ""}

      ${parsedResult ? `
        <div style="border:1px solid var(--border-strong);border-radius:10px;padding:10px 12px;background:rgba(0,240,181,0.05);display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
            <strong style="color:var(--neon-cyan);font-size:13px;">✓ ${parsedResult.contacts.length} contato(s) detectado(s)</strong>
            <span class="chip chip-blue">${esc(parsedResult.formatLabel)}</span>
          </div>
          <div style="font-size:11.5px;color:var(--muted);">
            Colunas mapeadas: <strong>${esc(parsedResult.mappedFields.join(", "))}</strong>
          </div>
          ${parsedResult.contacts.length ? `
            <div class="table-scroll-wrap table-wrap" style="max-height:175px;overflow:auto;">
              <table style="min-width:460px;font-size:11.5px;">
                <thead><tr><th>Nome</th><th>Empresa</th><th>Categoria</th><th>Status</th><th>Contato</th></tr></thead>
                <tbody>
                  ${parsedResult.contacts.slice(0, 5).map(c => `
                    <tr>
                      <td><strong>${esc(c.name)}</strong></td>
                      <td>${esc(c.company || "—")}</td>
                      <td>${esc(c.category)}</td>
                      <td>${esc(c.status)}</td>
                      <td>${esc(c.email || c.socials.whatsapp || c.phone || "—")}</td>
                    </tr>
                  `).join("")}
                </tbody>
              </table>
            </div>
            ${parsedResult.contacts.length > 5 ? `<div style="font-size:11px;color:var(--muted);">… e mais ${parsedResult.contacts.length - 5} contato(s).</div>` : ""}
          ` : `<div style="font-size:12px;color:var(--warn);">Nenhuma linha válida encontrada após o cabeçalho.</div>`}
        </div>

        <div class="grid-2" style="gap:8px;">
          <div class="field">
            <label>Modo de Importação</label>
            <select id="crmImportMode">
              <option value="merge" ${mergeMode === "merge" ? "selected" : ""}>Mesclar existentes (por E-mail ou Nome)</option>
              <option value="append" ${mergeMode === "append" ? "selected" : ""}>Adicionar todos como novos</option>
            </select>
          </div>
          <div class="field" style="display:flex;align-items:flex-end;">
            <label style="display:flex;align-items:center;gap:6px;text-transform:none;font-family:var(--font-sans);font-size:12px;cursor:pointer;margin-bottom:8px;">
              <input type="checkbox" id="crmImportAddCfg" ${addNewConfigs ? "checked" : ""}>
              Registrar novas categorias/status no CRM
            </label>
          </div>
        </div>
      ` : ""}

      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
        <button type="button" class="btn btn-ghost" id="btnImpCancel">Cancelar</button>
        <button type="button" class="btn btn-neon" id="btnImpConfirm" ${!parsedResult || !parsedResult.contacts.length ? "disabled" : ""}>
          Importar ${parsedResult?.contacts?.length ? `(${parsedResult.contacts.length})` : ""}
        </button>
      </div>
    `;

    const fileInp = body.querySelector("#crmImportFile");
    fileInp.onchange = async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      parseError = "";
      parsedResult = null;
      try {
        parsedResult = await parseContactsFile(f, cfg);
      } catch (err) {
        parseError = err?.message || "Erro ao ler o arquivo.";
      }
      renderImportBody(body);
    };

    const modeSel = body.querySelector("#crmImportMode");
    if (modeSel) modeSel.onchange = (e) => { mergeMode = e.target.value; };
    const cfgChk = body.querySelector("#crmImportAddCfg");
    if (cfgChk) cfgChk.onchange = (e) => { addNewConfigs = e.target.checked; };

    body.querySelector("#btnImpCancel").onclick = () => ui.closeModal();
    body.querySelector("#btnImpConfirm").onclick = () => {
      if (!parsedResult?.contacts?.length) return;
      if (!Array.isArray(proj.crm)) proj.crm = [];

      let added = 0;
      let updated = 0;

      parsedResult.contacts.forEach((incoming, idx) => {
        if (addNewConfigs) {
          if (incoming.category && !cfg.categories.includes(incoming.category)) {
            cfg.categories.push(incoming.category);
          }
          if (incoming.status && !cfg.statuses.includes(incoming.status)) {
            cfg.statuses.push(incoming.status);
          }
        }

        let match = null;
        if (mergeMode === "merge") {
          const inEmail = incoming.email.toLowerCase();
          const inName = incoming.name.toLowerCase();
          match = proj.crm.find(existing =>
            (inEmail && existing.email && existing.email.toLowerCase() === inEmail) ||
            (existing.name && existing.name.toLowerCase() === inName)
          );
        }

        if (match) {
          if (incoming.company) match.company = incoming.company;
          if (incoming.category) match.category = incoming.category;
          if (incoming.status) match.status = incoming.status;
          if (incoming.phone) match.phone = incoming.phone;
          if (incoming.email) match.email = incoming.email;
          if (incoming.rating) match.rating = incoming.rating;
          if (incoming.notes) match.notes = incoming.notes;
          if (incoming.tags.length) match.tags = [...new Set([...(match.tags || []), ...incoming.tags])];
          match.socials = { ...(match.socials || {}) };
          for (const [k, v] of Object.entries(incoming.socials)) {
            if (v) match.socials[k] = v;
          }
          updated++;
        } else {
          proj.crm.unshift({
            id: "C" + Date.now().toString(36) + idx.toString(36),
            ...incoming
          });
          added++;
        }
      });

      store.save(true);
      ui.closeModal();
      const summary = [
        added ? `${added} adicionado(s)` : "",
        updated ? `${updated} atualizado(s)` : ""
      ].filter(Boolean).join(" • ");
      ui.toast(`Importação concluída: ${summary}!`);
    };
  };

  ui.openModal("Importar Contatos CRM", "", renderImportBody);
}

// ==================== SHOTGUN MODAL (API + CSV) ====================
function openCrmShotgunModal(ui) {
  ui = getUi(ui);
  const proj = store.getActiveProject();
  if (!proj) return;
  const s = store.state.settings || {};
  let sgTab = "api";
  let events = [];
  let loading = false;
  let errMsg = "";
  let parsedCsv = null;

  const renderBody = (body) => {
    body.innerHTML = `
      <div class="seg-control" style="margin-bottom:10px;">
        <button type="button" class="seg-btn ${sgTab === "api" ? "active" : ""}" id="sgTabApi">${svgIcon("zap", 13)} API Shotgun</button>
        <button type="button" class="seg-btn ${sgTab === "csv" ? "active" : ""}" id="sgTabCsv">${svgIcon("upload", 13)} Planilha Shotgun (CSV)</button>
      </div>
      ${errMsg ? `<div style="color:var(--danger);font-size:12px;margin-bottom:8px;">${esc(errMsg)}</div>` : ""}
      ${sgTab === "api" ? `
        <div class="grid-2" style="gap:8px;margin-bottom:10px;">
          <div class="field"><label>Organizer ID</label><input type="text" id="sgOrgId" value="${esc(s.shotgunOrganizerId || "262145")}"></div>
          <div class="field" style="display:flex;align-items:flex-end;">
            <button type="button" class="btn btn-neon btn-sm" id="sgFetchBtn" ${loading ? "disabled" : ""}>${svgIcon("refresh", 13)} ${loading ? "Consultando..." : "Buscar Eventos Shotgun"}</button>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;max-height:240px;overflow-y:auto;">
          ${events.length ? events.map(ev => `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;">
              <div style="min-width:0;">
                <strong>${esc(ev.name)}</strong>
                <div style="font-size:11.5px;color:var(--muted);">${esc(ev.startTime || "—")} • ${ev.sold || 0} vendido(s)</div>
              </div>
              <button type="button" class="btn btn-sm btn-neon" data-sg-sync="${esc(ev.id)}">${svgIcon("download", 12)} Importar</button>
            </div>
          `).join("") : `<div style="font-size:12px;color:var(--muted);padding:12px;text-align:center;border:1px dashed var(--border);border-radius:8px;">Clique em "Buscar Eventos Shotgun" para listar seus eventos da API.</div>`}
        </div>
      ` : `
        <div class="field">
          <label>Arquivo CSV/TSV exportado da Shotgun Smartboard</label>
          <input type="file" id="sgCsvFile" accept=".csv,.tsv,.txt" style="padding:8px;cursor:pointer;">
        </div>
        ${parsedCsv ? `
          <div style="padding:10px;border:1px solid var(--border-strong);border-radius:8px;margin-top:8px;font-size:12.5px;">
            <strong>${parsedCsv.contacts.length}</strong> contato(s), <strong>${parsedCsv.lots.length}</strong> lote(s) e <strong>${parsedCsv.ledgerEntries.length}</strong> venda(s) prontos para importar.
          </div>
          <div style="display:flex;justify-content:flex-end;margin-top:10px;">
            <button type="button" class="btn btn-neon" id="sgCsvApply">Importar para CRM & Financeiro</button>
          </div>
        ` : ""}
      `}
    `;

    body.querySelector("#sgTabApi").onclick = () => { sgTab = "api"; errMsg = ""; renderBody(body); };
    body.querySelector("#sgTabCsv").onclick = () => { sgTab = "csv"; errMsg = ""; renderBody(body); };

    const fetchBtn = body.querySelector("#sgFetchBtn");
    if (fetchBtn) {
      fetchBtn.onclick = async () => {
        const orgId = body.querySelector("#sgOrgId").value.trim();
        s.shotgunOrganizerId = orgId;
        loading = true; errMsg = ""; renderBody(body);
        const res = await fetchShotgunEvents(s.shotgunApiKey, orgId);
        loading = false;
        if (!res.ok) errMsg = res.error || "Falha ao consultar API Shotgun.";
        else events = res.events || [];
        renderBody(body);
      };
    }

    body.querySelectorAll("[data-sg-sync]").forEach(btn => {
      btn.onclick = async () => {
        btn.disabled = true;
        btn.textContent = "Sincronizando...";
        const res = await syncShotgunToProject(proj, s.shotgunApiKey, s.shotgunOrganizerId, btn.dataset.sgSync);
        if (!res.ok) {
          errMsg = res.error || "Erro ao sincronizar evento.";
          renderBody(body);
          return;
        }
        store.save(true);
        ui.closeModal();
        const sm = res.summary;
        ui.toast(`Shotgun sincronizado: +${sm.crmAdded} contatos, +${sm.salesAdded} vendas, +${sm.lotsAdded} lotes!`);
      };
    });

    const csvInp = body.querySelector("#sgCsvFile");
    if (csvInp) {
      csvInp.onchange = async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        const payload = /\.xlsx?$/i.test(f.name) ? await f.arrayBuffer() : await f.text();
        const parsed = await parseShotgunSpreadsheetFile(f.name, payload);
        if (!parsed.ok) { errMsg = parsed.error; parsedCsv = null; }
        else { errMsg = ""; parsedCsv = parsed; }
        renderBody(body);
      };
    }

    const applyBtn = body.querySelector("#sgCsvApply");
    if (applyBtn && parsedCsv) {
      applyBtn.onclick = () => {
        const sm = applyShotgunImportToProject(proj, parsedCsv);
        store.save(true);
        ui.closeModal();
        ui.toast(`Shotgun importado: +${sm.crmAdded} contatos, +${sm.salesAdded} vendas, +${sm.lotsAdded} lotes!`);
      };
    }
  };

  ui.openModal("Importar Shotgun (API / CSV)", "", renderBody);
}

// ==================== DUPLICATE CONTACTS DETECTOR & MERGER ====================
function findDuplicateClusters(contacts) {
  const normName = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const normPhone = (s) => String(s || "").replace(/\D/g, "").slice(-9);
  const visited = new Set();
  const clusters = [];

  for (let i = 0; i < contacts.length; i++) {
    if (visited.has(i)) continue;
    const a = contacts[i];
    const aEmail = String(a.email || "").trim().toLowerCase();
    const aPhone = normPhone(a.phone || a.socials?.whatsapp);
    const aName = normName(a.name);
    const group = [a];
    visited.add(i);

    for (let j = i + 1; j < contacts.length; j++) {
      if (visited.has(j)) continue;
      const b = contacts[j];
      const bEmail = String(b.email || "").trim().toLowerCase();
      const bPhone = normPhone(b.phone || b.socials?.whatsapp);
      const bName = normName(b.name);
      const sameEmail = aEmail && bEmail && aEmail === bEmail;
      const samePhone = aPhone.length >= 8 && bPhone.length >= 8 && aPhone === bPhone;
      const sameName = aName.length >= 4 && bName.length >= 4 && (aName === bName || aName.includes(bName) || bName.includes(aName));
      if (sameEmail || samePhone || sameName) {
        group.push(b);
        visited.add(j);
      }
    }
    if (group.length > 1) clusters.push(group);
  }
  return clusters;
}

function openCrmDuplicatesModal(ui) {
  ui = getUi(ui);
  const proj = store.getActiveProject();
  if (!proj) return;

  const renderModal = (body) => {
    const clusters = findDuplicateClusters(proj.crm || []);
    body.innerHTML = clusters.length ? `
      <div class="info-banner" style="font-size:12px;margin-bottom:10px;">
        Encontrado(s) <strong>${clusters.length}</strong> grupo(s) de contatos duplicados (por e-mail, telefone/WhatsApp ou nome similar). Mesclar preserva todas as tags, notas e redes sociais.
      </div>
      <div style="display:flex;flex-direction:column;gap:10px;max-height:380px;overflow-y:auto;">
        ${clusters.map((grp, gi) => `
          <div style="border:1px solid var(--border);border-radius:10px;padding:10px 12px;background:rgba(255,255,255,0.02);">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap;">
              <strong>Grupo #${gi + 1} (${grp.length} contatos)</strong>
              <button type="button" class="btn btn-sm btn-neon" data-merge-grp="${gi}">${svgIcon("check", 12)} Mesclar em 1 Contato</button>
            </div>
            ${grp.map(c => `
              <div style="font-size:12px;color:var(--muted);padding:3px 0;border-top:1px solid var(--border);">
                <strong style="color:var(--text);">${esc(c.name)}</strong> • ${esc(c.email || "sem email")} • ${esc(c.phone || c.socials?.whatsapp || "sem tel")} • ${(c.tags || []).map(t => "#" + esc(t)).join(" ")}
              </div>
            `).join("")}
          </div>
        `).join("")}
      </div>
    ` : `<div style="padding:24px;text-align:center;color:var(--muted);">Nenhum contato duplicado encontrado no CRM!</div>`;

    body.querySelectorAll("[data-merge-grp]").forEach(btn => {
      btn.onclick = () => {
        const grp = clusters[Number(btn.dataset.mergeGrp)];
        if (!grp || grp.length < 2) return;
        store.pushUndoSnapshot(`Mesclar duplicados (${grp[0].name})`);
        const primary = grp[0];
        const removeIds = new Set();
        for (let k = 1; k < grp.length; k++) {
          const dup = grp[k];
          removeIds.add(dup.id);
          if (!primary.company && dup.company) primary.company = dup.company;
          if (!primary.email && dup.email) primary.email = dup.email;
          if (!primary.phone && dup.phone) primary.phone = dup.phone;
          primary.rating = Math.max(Number(primary.rating || 5), Number(dup.rating || 5));
          primary.tags = [...new Set([...(primary.tags || []), ...(dup.tags || [])])];
          if (dup.notes && dup.notes !== primary.notes) {
            primary.notes = primary.notes ? `${primary.notes}<br><hr>${dup.notes}` : dup.notes;
          }
          primary.socials = { ...(primary.socials || {}) };
          for (const [sk, sv] of Object.entries(dup.socials || {})) {
            if (!primary.socials[sk] && sv) primary.socials[sk] = sv;
          }
          primary.links = [...(primary.links || []), ...(dup.links || [])];
          store.moveToTrash("crm", dup, `${dup.name} (mesclado)`);
        }
        proj.crm = proj.crm.filter(c => !removeIds.has(c.id));
        store.save(true);
        ui.toast(`Mesclados ${grp.length} contatos em "${primary.name}"!`);
        renderModal(body);
      };
    });
  };

  ui.openModal("Verificar & Mesclar Duplicados", "", renderModal);
}

// ==================== MAIN CRM MODULE RENDERER ====================
export function renderCrm(root, ui) {
  ui = getUi(ui);
  const proj = store.getActiveProject();
  if (!proj) return;
  if (!Array.isArray(proj.crm)) proj.crm = [];
  const cfg = ensureCrmConfig(proj);

  const allContacts = proj.crm;
  const catOptions = getSelectOptions(cfg.categories, allContacts.map(c => c.category));
  const statusOptions = getSelectOptions(cfg.statuses, allContacts.map(c => c.status));

  root.innerHTML = `
    <div class="toolbar" style="gap:8px;flex-wrap:wrap;">
      <div class="toolbar-group" style="flex:1 1 320px;min-width:0;">
        <input type="text" id="crmSearch" value="${esc(cSearch)}" placeholder="Buscar nome, empresa, tag, nota..." style="flex:1 1 180px;min-width:140px;max-width:280px;" data-collab-id="crm-search">
        <select id="crmCat" style="flex:0 1 165px;min-width:125px;width:auto;">
          <option value="">Todas Categorias</option>
          ${catOptions.map(x => `<option value="${esc(x)}" ${cCat === x ? "selected" : ""}>${esc(x)}</option>`).join("")}
        </select>
        <select id="crmStatus" style="flex:0 1 155px;min-width:120px;width:auto;">
          <option value="">Todos Status</option>
          ${statusOptions.map(x => `<option value="${esc(x)}" ${cStatus === x ? "selected" : ""}>${esc(x)}</option>`).join("")}
        </select>
        <button type="button" class="btn btn-sm ${cOnlyVip ? "btn-neon" : ""}" id="btnCrmVipFilter" title="Filtrar somente contatos VIP / Favoritos">${svgIcon("star", 12)} VIPs</button>
        <button type="button" class="btn btn-sm" id="btnCrmSaveFilter" title="Salvar filtro atual">${svgIcon("bookmark", 12)} Salvar Filtro</button>
      </div>

      <div class="toolbar-group" style="flex-wrap:wrap;">
        <div class="seg-control view-toggle-bar" role="tablist" aria-label="Modo de visualização do CRM">
          <button type="button" class="seg-btn ${cView === "cards" ? "active" : ""}" data-crm-view="cards" title="Visualização em Cards">${svgIcon("grid", 13)} Cards</button>
          <button type="button" class="seg-btn ${cView === "list" ? "active" : ""}" data-crm-view="list" title="Visualização em Lista">${svgIcon("list", 13)} Lista</button>
          <button type="button" class="seg-btn ${cView === "table" ? "active" : ""}" data-crm-view="table" title="Visualização em Tabela">${svgIcon("table", 13)} Tabela</button>
          <button type="button" class="seg-btn ${cView === "pipeline" ? "active" : ""}" data-crm-view="pipeline" title="Pipeline Kanban por Status">${svgIcon("kanban", 13)} Pipeline</button>
        </div>
        <button type="button" class="btn btn-sm" id="btnCrmShotgun" title="Importar contatos da Shotgun (API ou CSV)">${svgIcon("ticket", 13)} Shotgun</button>
        <button type="button" class="btn btn-sm" id="btnCrmDupes" title="Detectar e mesclar contatos duplicados">${svgIcon("users", 13)} Duplicados</button>
        <button type="button" class="btn btn-sm" id="btnCrmSettings" title="Gerenciar categorias e status do CRM">${svgIcon("settings", 13)} Categorias & Status</button>
        <button type="button" class="btn btn-sm" id="btnCrmImport" title="Importar contatos CSV, TSV ou Excel">${svgIcon("upload", 13)} Importar</button>
        <button type="button" class="btn btn-sm" id="btnCrmExport" title="Exportar contatos para CSV (Excel)">${svgIcon("download", 13)} Exportar CSV</button>
        <button type="button" class="btn btn-sm btn-ghost" id="btnCrmExportVcf" title="Exportar contatos em vCard (.vcf) para iOS/Android">${svgIcon("download", 12)} vCard (.vcf)</button>
      </div>
    </div>

    ${(proj.crmSavedFilters || []).length ? `
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;align-items:center;" id="crmSavedFiltersBar">
        <span style="font-size:11px;color:var(--muted);">${svgIcon("filter", 12)} Filtros salvos:</span>
        ${proj.crmSavedFilters.map(f => `
          <span class="saved-filter-pill chip chip-cyan" style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
            <span data-apply-cf="${esc(f.id)}">${esc(f.name)}</span>
            <button type="button" data-del-cf="${esc(f.id)}" style="background:none;border:none;color:inherit;cursor:pointer;padding:0;line-height:1;">×</button>
          </span>
        `).join("")}
      </div>
    ` : ""}

    <div id="crmBulkBar"></div>
    <div id="crmContent"></div>
  `;

  const bindItemActions = (container) => {
    container.querySelectorAll("[data-crm-url]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        openExternalLink(btn.dataset.crmUrl);
      };
    });
    container.querySelectorAll("[data-cedit]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const c = proj.crm.find(x => x.id === btn.dataset.cedit);
        if (c) openCrmModal(c, ui);
      };
    });
    container.querySelectorAll("[data-cdel]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const target = proj.crm.find(x => x.id === btn.dataset.cdel);
        ui.confirmModal("Mover Contato para Lixeira?", `Deseja mover "${target?.name || "este contato"}" para a lixeira (30 dias)?`, () => {
          store.pushUndoSnapshot(`Excluir contato ${target?.name || ""}`);
          if (target) store.moveToTrash("crm", target, target.name || "Contato");
          proj.crm = proj.crm.filter(x => x.id !== btn.dataset.cdel);
          closeFloatingWindow(`crm-${btn.dataset.cdel}`);
          store.save(true);
          if (typeof ui.toastUndo === "function") ui.toastUndo(`Contato "${target?.name || ""}" movido para a lixeira.`);
          else ui.toast("Contato movido para a lixeira.");
        });
      };
    });
  };

  const renderBulkBar = (visibleList) => {
    const host = root.querySelector("#crmBulkBar");
    if (!host) return;
    // Prune deleted ids
    const validIds = new Set((proj.crm || []).map(c => c.id));
    for (const id of Array.from(selectedCrmIds)) if (!validIds.has(id)) selectedCrmIds.delete(id);

    const n = selectedCrmIds.size;
    if (!n) { host.innerHTML = ""; return; }
    host.innerHTML = `
      <div class="bulk-bar-inline batch-bar" style="margin-bottom:10px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <strong>${svgIcon("check-circle", 14)} ${n} contato(s) selecionado(s)</strong>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <select id="crmBulkStatusSel" style="width:auto;padding:4px 8px;font-size:12px;">
            ${statusOptions.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join("")}
          </select>
          <button type="button" class="btn btn-sm" id="crmBulkSetStatus">Aplicar Status</button>
          <button type="button" class="btn btn-sm" id="crmBulkAddTag">${svgIcon("tags", 12)} Aplicar Tag</button>
          <button type="button" class="btn btn-sm" id="crmBulkExport">${svgIcon("download", 12)} Exportar CSV</button>
          <button type="button" class="btn btn-sm btn-danger" id="crmBulkTrash">${svgIcon("trash", 12)} Lixeira</button>
          <button type="button" class="btn btn-sm btn-ghost" id="crmBulkClear">${svgIcon("close", 12)} Limpar</button>
        </div>
      </div>
    `;
    const getSelected = () => (proj.crm || []).filter(c => selectedCrmIds.has(c.id));
    host.querySelector("#crmBulkSetStatus").onclick = () => {
      const st = host.querySelector("#crmBulkStatusSel").value;
      store.pushUndoSnapshot(`Alterar status de ${n} contatos`);
      getSelected().forEach(c => { c.status = st; });
      store.save(true);
      ui.toast(`Status atualizado para "${st}" em ${n} contato(s)!`);
    };
    host.querySelector("#crmBulkAddTag").onclick = () => {
      ui.promptModal("Aplicar Tag em Lote", "Tag para adicionar aos contatos selecionados", "VIP", (tag) => {
        const clean = tag.replace(/^#/, "").trim();
        if (!clean) return;
        store.pushUndoSnapshot(`Aplicar tag #${clean} em ${n} contatos`);
        getSelected().forEach(c => {
          c.tags = [...new Set([...(c.tags || []), clean])];
        });
        store.save(true);
        ui.toast(`Tag #${clean} aplicada em ${n} contato(s)!`);
      });
    };
    host.querySelector("#crmBulkExport").onclick = () => exportCrmCsv(proj, ui, getSelected());
    host.querySelector("#crmBulkTrash").onclick = () => {
      ui.confirmModal(`Mover ${n} Contato(s) para Lixeira?`, `Enviar ${n} contato(s) selecionado(s) para a lixeira (30 dias)?`, () => {
        store.pushUndoSnapshot(`Excluir ${n} contatos`);
        getSelected().forEach(c => store.moveToTrash("crm", c, c.name || "Contato"));
        proj.crm = proj.crm.filter(c => !selectedCrmIds.has(c.id));
        selectedCrmIds.clear();
        store.save(true);
        if (typeof ui.toastUndo === "function") ui.toastUndo(`${n} contato(s) movido(s) para a lixeira.`);
        else ui.toast(`${n} contato(s) movido(s) para a lixeira.`);
      });
    };
    host.querySelector("#crmBulkClear").onclick = () => { selectedCrmIds.clear(); renderContent(); };
  };

  const renderContent = () => {
    const q = cSearch.trim().toLowerCase();
    const list = (proj.crm || []).filter(c => {
      if (cOnlyVip && !c.starred) return false;
      if (cCat && c.category !== cCat) return false;
      if (cStatus && c.status !== cStatus) return false;
      if (q) {
        const hay = [
          c.name,
          c.company,
          c.category,
          c.status,
          c.email,
          c.phone,
          c.socials?.whatsapp,
          c.socials?.instagram,
          c.socials?.linkedin,
          htmlToPlainText(c.notes),
          ...(c.tags || [])
        ].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    renderBulkBar(list);

    const host = root.querySelector("#crmContent");
    if (!list.length) {
      host.innerHTML = `<div class="card" style="color:var(--muted);text-align:center;padding:28px;">Nenhum contato encontrado com os filtros atuais.</div>`;
      return;
    }

    if (cView === "cards") {
      host.innerHTML = `<div class="grid-3" id="crmGrid">${list.map(c => {
        const rating = Math.max(1, Math.min(5, Number(c.rating || 5)));
        const socialBar = renderSocialBarHtml(c);
        const notesHtml = c.notes ? renderRichHtml(c.notes) : `<span style="color:var(--muted);">Sem observações.</span>`;
        return `
          <div class="card card-3d" data-collab-id="crm-${esc(c.id)}" style="display:flex;flex-direction:column;min-width:0;margin-bottom:0;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:8px;">
              <div style="display:flex;align-items:flex-start;gap:7px;min-width:0;">
                <input type="checkbox" data-cchk="${esc(c.id)}" ${selectedCrmIds.has(c.id) ? "checked" : ""} title="Selecionar contato" style="margin-top:3px;cursor:pointer;flex-shrink:0;">
                <div style="min-width:0;">
                  <strong style="font-size:15px;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;" data-cedit="${esc(c.id)}">${esc(c.name)}</strong>
                  ${c.company ? `<div style="font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(c.company)}</div>` : ""}
                  <div style="font-size:11.5px;color:var(--neon-cyan);margin-top:2px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <span>${esc(c.category || "Sem categoria")}</span>
                    ${renderFollowUpBadge(c.nextFollowUp)}
                  </div>
                </div>
              </div>
              <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                <button type="button" class="crm-vip-star icon-btn ${c.starred ? "active" : ""}" data-cvip="${esc(c.id)}" title="Favoritar / VIP" style="width:24px;height:24px;color:${c.starred ? "#f59e0b" : "var(--muted)"};">${svgIcon("star", 13)}</button>
                <span class="chip ${statusChipClass(c.status)}">${esc(c.status || "—")}</span>
              </div>
            </div>

            ${(c.email || c.phone) ? `
              <div style="font-size:12px;color:var(--muted);margin-bottom:8px;display:flex;flex-direction:column;gap:2px;overflow:hidden;">
                ${c.email ? `<div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${svgIcon("mail", 12)} ${esc(c.email)}</div>` : ""}
                ${c.phone ? `<div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${svgIcon("phone", 12)} ${esc(c.phone)}</div>` : ""}
              </div>
            ` : ""}

            ${(c.tags || []).length ? `
              <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px;">
                ${c.tags.map(tg => `<span class="chip chip-purple" style="font-size:10px;">#${esc(tg)}</span>`).join("")}
              </div>
            ` : ""}

            ${socialBar ? `<div style="margin-bottom:9px;">${socialBar}</div>` : ""}

            <div class="crm-notes-preview" style="font-size:12.5px;margin-bottom:12px;max-height:92px;overflow-y:auto;line-height:1.5;word-break:break-word;">${notesHtml}</div>

            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:auto;padding-top:8px;border-top:1px solid var(--border);">
              <span style="color:var(--warn);letter-spacing:1.5px;font-size:13px;" title="Avaliação ${rating}/5">${"★".repeat(rating)}<span style="opacity:0.25;">${"★".repeat(5 - rating)}</span></span>
              <div style="display:flex;gap:6px;">
                <button type="button" class="btn btn-sm" data-cedit="${esc(c.id)}">${svgIcon("edit", 12)} Editar</button>
                <button type="button" class="btn btn-sm btn-danger" data-cdel="${esc(c.id)}" title="Excluir contato">${svgIcon("trash", 12)}</button>
              </div>
            </div>
          </div>
        `;
      }).join("")}</div>`;
    } else if (cView === "list") {
      host.innerHTML = `<div style="display:flex;flex-direction:column;gap:8px;" id="crmList">${list.map(c => {
        const rating = Math.max(1, Math.min(5, Number(c.rating || 5)));
        const initial = (c.name || "?").slice(0, 1).toUpperCase();
        const socialBar = renderSocialBarHtml(c, { compact: true });
        const snippet = htmlToPlainText(c.notes || "");
        return `
          <div class="card" data-collab-id="crm-${esc(c.id)}" style="margin-bottom:0;padding:11px 14px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:11px;flex:1 1 260px;min-width:0;">
              <input type="checkbox" data-cchk="${esc(c.id)}" ${selectedCrmIds.has(c.id) ? "checked" : ""} title="Selecionar contato" style="cursor:pointer;flex-shrink:0;">
              <div style="width:36px;height:36px;border-radius:10px;background:linear-gradient(135deg,rgba(0,240,181,0.22),rgba(168,85,247,0.22));border:1px solid var(--border-strong);display:grid;place-items:center;font-weight:800;font-family:var(--font-display);color:var(--neon-cyan);flex-shrink:0;">${esc(initial)}</div>
              <div style="min-width:0;flex:1;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <strong style="font-size:14px;cursor:pointer;" data-cedit="${esc(c.id)}">${esc(c.name)}</strong>
                  ${c.company ? `<span style="font-size:12px;color:var(--muted);">• ${esc(c.company)}</span>` : ""}
                  <span style="font-size:11px;color:var(--neon-cyan);font-family:var(--font-mono);">${esc(c.category || "")}</span>
                  <span class="chip ${statusChipClass(c.status)}">${esc(c.status || "—")}</span>
                </div>
                <div style="font-size:12px;color:var(--muted);margin-top:3px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                  ${c.email ? `<span>${svgIcon("mail", 12)} ${esc(c.email)}</span>` : ""}
                  ${c.phone ? `<span>${svgIcon("phone", 12)} ${esc(c.phone)}</span>` : ""}
                  ${snippet ? `<span style="max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:0.85;">${esc(snippet)}</span>` : ""}
                </div>
                ${(c.tags || []).length ? `
                  <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:5px;">
                    ${c.tags.slice(0, 6).map(tg => `<span class="chip chip-purple" style="font-size:10px;">#${esc(tg)}</span>`).join("")}
                  </div>
                ` : ""}
              </div>
            </div>

            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:flex-end;">
              ${socialBar}
              <span style="color:var(--warn);font-size:12px;letter-spacing:1px;white-space:nowrap;" title="Avaliação ${rating}/5">${"★".repeat(rating)}<span style="opacity:0.25;">${"★".repeat(5 - rating)}</span></span>
              <div style="display:flex;gap:5px;">
                <button type="button" class="btn btn-sm" data-cedit="${esc(c.id)}">${svgIcon("edit", 12)} Editar</button>
                <button type="button" class="btn btn-sm btn-danger" data-cdel="${esc(c.id)}" title="Excluir contato">${svgIcon("trash", 12)}</button>
              </div>
            </div>
          </div>
        `;
      }).join("")}</div>`;
    } else if (cView === "pipeline") {
      const cols = getSelectOptions(cfg.statuses, list.map(c => c.status));
      host.innerHTML = `
        <div class="crm-pipeline" style="display:grid;grid-template-columns:repeat(${Math.max(1, cols.length)},minmax(230px,1fr));gap:10px;overflow-x:auto;padding-bottom:6px;">
          ${cols.map(st => {
            const colItems = list.filter(c => (c.status || cols[0]) === st);
            return `
              <div class="crm-pipe-col card" data-pipe-status="${esc(st)}" style="margin-bottom:0;padding:10px;display:flex;flex-direction:column;gap:8px;min-height:260px;">
                <div style="display:flex;justify-content:space-between;align-items:center;padding-bottom:6px;border-bottom:1px solid var(--border);">
                  <span class="chip ${statusChipClass(st)}">${esc(st)}</span>
                  <span class="mono" style="font-size:11px;color:var(--muted);">${colItems.length}</span>
                </div>
                <div style="display:flex;flex-direction:column;gap:7px;flex:1;">
                  ${colItems.map(c => `
                    <div class="card" draggable="true" data-pipe-cid="${esc(c.id)}" data-cedit="${esc(c.id)}" style="margin-bottom:0;padding:9px 10px;cursor:grab;">
                      <strong style="font-size:13px;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(c.name)}</strong>
                      ${c.company ? `<div style="font-size:11px;color:var(--muted);">${esc(c.company)}</div>` : ""}
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;margin-top:5px;">
                        <span style="font-size:10.5px;color:var(--neon-cyan);">${esc(c.category || "")}</span>
                        ${renderSocialBarHtml(c, { compact: true })}
                      </div>
                    </div>
                  `).join("") || `<div style="font-size:11.5px;color:var(--muted);text-align:center;padding:18px 6px;">Arraste contatos aqui</div>`}
                </div>
              </div>
            `;
          }).join("")}
        </div>
      `;
      let dragCid = null;
      host.querySelectorAll("[data-pipe-cid]").forEach(card => {
        card.ondragstart = (e) => {
          dragCid = card.dataset.pipeCid;
          e.dataTransfer?.setData("text/plain", dragCid);
        };
      });
      host.querySelectorAll("[data-pipe-status]").forEach(col => {
        col.ondragover = (e) => { e.preventDefault(); col.style.borderColor = "var(--neon-cyan)"; };
        col.ondragleave = () => { col.style.borderColor = ""; };
        col.ondrop = (e) => {
          e.preventDefault();
          col.style.borderColor = "";
          const cid = dragCid || e.dataTransfer?.getData("text/plain");
          const nextSt = col.dataset.pipeStatus;
          const target = proj.crm.find(x => x.id === cid);
          if (target && nextSt && target.status !== nextSt) {
            target.status = nextSt;
            store.save(true);
            ui.toast(`"${target.name}" movido para ${nextSt}`);
          }
        };
      });
    } else {
      host.innerHTML = `
        <div class="table-scroll-wrap table-wrap">
          <table id="crmTable">
            <thead>
              <tr>
                <th>Nome / Empresa</th>
                <th>Categoria</th>
                <th>Status</th>
                <th>Contato</th>
                <th>Redes & WhatsApp</th>
                <th>Tags</th>
                <th>Nota</th>
                <th style="text-align:right;">Ações</th>
              </tr>
            </thead>
            <tbody>
              ${list.map(c => {
                const rating = Math.max(1, Math.min(5, Number(c.rating || 5)));
                const socialBar = renderSocialBarHtml(c, { compact: true });
                return `
                  <tr data-collab-id="crm-${esc(c.id)}">
                    <td>
                      <strong style="cursor:pointer;" data-cedit="${esc(c.id)}">${esc(c.name)}</strong>
                      ${c.company ? `<div style="font-size:11.5px;color:var(--muted);">${esc(c.company)}</div>` : ""}
                    </td>
                    <td style="white-space:nowrap;color:var(--neon-cyan);font-size:12px;">${esc(c.category || "—")}</td>
                    <td><span class="chip ${statusChipClass(c.status)}">${esc(c.status || "—")}</span></td>
                    <td style="font-size:12px;color:var(--muted);white-space:nowrap;">
                      ${c.email ? `<div>${svgIcon("mail", 12)} ${esc(c.email)}</div>` : ""}
                      ${c.phone ? `<div>${svgIcon("phone", 12)} ${esc(c.phone)}</div>` : ""}
                      ${!c.email && !c.phone ? "—" : ""}
                    </td>
                    <td>${socialBar || `<span style="color:var(--muted);font-size:11.5px;">—</span>`}</td>
                    <td>
                      <div style="display:flex;flex-wrap:wrap;gap:3px;max-width:170px;">
                        ${(c.tags || []).slice(0, 4).map(tg => `<span class="chip chip-purple" style="font-size:10px;">#${esc(tg)}</span>`).join("") || `<span style="color:var(--muted);font-size:11.5px;">—</span>`}
                      </div>
                    </td>
                    <td style="white-space:nowrap;color:var(--warn);font-size:12px;" title="${rating}/5">${"★".repeat(rating)}<span style="opacity:0.25;">${"★".repeat(5 - rating)}</span></td>
                    <td style="white-space:nowrap;text-align:right;">
                      <button type="button" class="btn btn-sm" data-cedit="${esc(c.id)}" title="Editar">${svgIcon("edit", 12)}</button>
                      <button type="button" class="btn btn-sm btn-danger" data-cdel="${esc(c.id)}" title="Excluir">${svgIcon("trash", 12)}</button>
                    </td>
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table>
        </div>
      `;
    }

    host.querySelectorAll("[data-cvip]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const target = proj.crm.find(x => x.id === btn.dataset.cvip);
        if (!target) return;
        target.starred = !target.starred;
        store.save(true);
      };
    });
    host.querySelectorAll("[data-cchk]").forEach(chk => {
      chk.onclick = (e) => e.stopPropagation();
      chk.onchange = () => {
        if (chk.checked) selectedCrmIds.add(chk.dataset.cchk);
        else selectedCrmIds.delete(chk.dataset.cchk);
        renderBulkBar(list);
      };
    });
    bindItemActions(host);
  };

  root.querySelector("#crmSearch").oninput = (e) => { cSearch = e.target.value; renderContent(); };
  root.querySelector("#crmCat").onchange = (e) => { cCat = e.target.value; renderContent(); };
  root.querySelector("#crmStatus").onchange = (e) => { cStatus = e.target.value; renderContent(); };
  root.querySelectorAll("[data-crm-view]").forEach(btn => {
    btn.onclick = () => {
      cView = btn.dataset.crmView;
      root.querySelectorAll("[data-crm-view]").forEach(b => b.classList.toggle("active", b.dataset.crmView === cView));
      renderContent();
    };
  });
  root.querySelector("#btnCrmVipFilter").onclick = () => {
    cOnlyVip = !cOnlyVip;
    renderCrm(root, ui);
  };
  root.querySelector("#btnCrmShotgun").onclick = () => openCrmShotgunModal(ui);
  root.querySelector("#btnCrmDupes").onclick = () => openCrmDuplicatesModal(ui);
  root.querySelector("#btnCrmSaveFilter").onclick = () => {
    if (!cSearch && !cCat && !cStatus) return ui.toast("Aplique uma busca, categoria ou status antes de salvar o filtro.");
    ui.promptModal("Salvar Filtro CRM", "Nome do filtro rápido", cCat || cStatus || cSearch, (name) => {
      proj.crmSavedFilters = proj.crmSavedFilters || [];
      proj.crmSavedFilters.push({ id: uid("cf-"), name, search: cSearch, category: cCat, status: cStatus });
      store.save(true);
      ui.toast(`Filtro "${name}" salvo!`);
    });
  };
  root.querySelectorAll("[data-apply-cf]").forEach(el => {
    el.onclick = () => {
      const f = (proj.crmSavedFilters || []).find(x => x.id === el.dataset.applyCf);
      if (!f) return;
      cSearch = f.search || "";
      cCat = f.category || "";
      cStatus = f.status || "";
      renderCrm(root, ui);
    };
  });
  root.querySelectorAll("[data-del-cf]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      proj.crmSavedFilters = (proj.crmSavedFilters || []).filter(x => x.id !== btn.dataset.delCf);
      store.save(true);
    };
  });
  root.querySelector("#btnCrmSettings").onclick = () => openCrmSettingsModal(ui);
  root.querySelector("#btnCrmImport").onclick = () => openCrmImportModal(ui);
  root.querySelector("#btnCrmExport").onclick = () => exportCrmCsv(proj, ui);
  root.querySelector("#btnCrmExportVcf").onclick = () => exportContactsVcard(proj.crm || [], `${String(proj.name || "stageos").replace(/[^\w\-]+/g, "_")}_contatos.vcf`, ui);

  // Drag & Drop CSV/XLSX directly onto CRM tab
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
    if (!file || !/\.(csv|tsv|xlsx|xls|xml|txt)$/i.test(file.name)) return;
    e.preventDefault();
    try {
      const res = await parseContactsFile(file, cfg);
      if (!res.contacts?.length) return ui.toast("Nenhum contato encontrado no arquivo solto.");
      let added = 0;
      res.contacts.forEach((c, idx) => {
        proj.crm.unshift({ id: "C" + Date.now().toString(36) + idx.toString(36), ...c });
        added++;
      });
      store.save(true);
      ui.toast(`${added} contato(s) importado(s) via Drag & Drop!`);
    } catch (err) {
      ui.toast(err?.message || "Erro ao importar arquivo.");
    }
  };

  renderContent();
}
