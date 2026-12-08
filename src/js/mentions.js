import { store } from "./store.js";
import { collab } from "./collab.js";
import { esc, fmtBRL } from "./utils/helpers.js";
import { svgIcon } from "./utils/icons.js";

let initialized = false;
let popupEl = null;
let popoverEl = null;
let activeInput = null;
let activeStart = -1;
let currentItems = [];
let selectedIdx = 0;

/**
 * Formats a mention span WITHOUT the '@' character prefix, styled Bold + Underline.
 */
export function formatMentionHtml(type, id, label) {
  const safeType = esc(type || "member");
  const safeId = esc(id || "");
  const safeLabel = esc(label || "");
  return `<span class="rt-mention" contenteditable="false" data-mention-type="${safeType}" data-mention-id="${safeId}" data-mention-label="${safeLabel}" style="font-weight:700;text-decoration:underline;text-underline-offset:2px;cursor:pointer;">${safeLabel}</span>`;
}

function kindFromType(type) {
  switch (type) {
    case "member":   return "Membro";
    case "bot":      return "Agente IA";
    case "task":     return "Tarefa";
    case "crm":      return "Contato";
    case "calendar": return "Evento";
    case "note":     return "Nota";
    case "file":     return "Arquivo/Link";
    case "finance":  return "Financeiro";
    case "tag":      return "Tag";
    default:         return "Referência";
  }
}

function getPillClass(typeOrKind) {
  switch (typeOrKind) {
    case "member":
    case "Membro":       return "member";
    case "bot":
    case "Agente IA":    return "bot";
    case "task":
    case "Tarefa":       return "task";
    case "crm":
    case "Contato":      return "contact";
    case "calendar":
    case "Evento":       return "calendar";
    case "note":
    case "Nota":         return "note";
    case "file":
    case "Arquivo/Link": return "file";
    case "finance":
    case "Financeiro":   return "finance";
    case "tag":
    case "Tag":          return "tag";
    default:             return "member";
  }
}

function getPillIcon(typeOrKind) {
  switch (typeOrKind) {
    case "member":
    case "Membro":       return svgIcon("user", 13);
    case "bot":
    case "Agente IA":    return svgIcon("bot", 13);
    case "task":
    case "Tarefa":       return svgIcon("tasks", 13);
    case "crm":
    case "Contato":      return svgIcon("crm", 13);
    case "calendar":
    case "Evento":       return svgIcon("calendar", 13);
    case "note":
    case "Nota":         return svgIcon("notes", 13);
    case "file":
    case "Arquivo/Link": return svgIcon("files", 13);
    case "finance":
    case "Financeiro":   return svgIcon("finance", 13);
    case "tag":
    case "Tag":          return svgIcon("tags", 13);
    default:             return svgIcon("sparkles", 13);
  }
}

/**
 * Collects all mentionable entities across the entire STAGE//OS active workspace:
 * team members, AI bots/profiles, tasks, CRM contacts, calendar events, notes,
 * files/links, financial ledger entries, and tags.
 */
export function collectMentionEntities(query = "", { trigger = "@", limit = 30 } = {}) {
  const proj = store.getActiveProject();
  const q = String(query || "").trim().toLowerCase();
  const out = [];
  const seen = new Set();

  const push = ({ type, id, kind, icon, label, sub = "", insert, url = "" }) => {
    const cleanLabel = String(label || "").trim();
    if (!cleanLabel) return;
    const key = `${type}:${String(id || cleanLabel).toLowerCase()}`;
    if (seen.has(key)) return;
    if (q) {
      const hay = `${cleanLabel} ${sub} ${kind} ${id || ""}`.toLowerCase();
      if (!hay.includes(q)) return;
    }
    seen.add(key);
    out.push({
      type,
      id: String(id || cleanLabel),
      kind: kind || kindFromType(type),
      icon: icon || getPillIcon(type),
      label: cleanLabel,
      sub: String(sub || ""),
      insert: insert || `@${cleanLabel}`,
      url: url || ""
    });
  };

  // Collect all tags first (used by both # and @)
  const tagSet = new Set();
  if (proj) {
    (proj.customTags || []).forEach(c => { if (c?.name) tagSet.add(c.name); });
    (proj.tags || []).forEach(c => { if (typeof c === "string") tagSet.add(c); else if (c?.name) tagSet.add(c.name); });
    (proj.tasks || []).forEach(t => {
      (t.tags || []).forEach(tg => tagSet.add(tg));
      (t.phases || []).forEach(ph => tagSet.add(ph));
    });
    (proj.finance?.ledger || []).forEach(f => (f.tags || []).forEach(tg => tagSet.add(tg)));
    (proj.crm || []).forEach(c => (c.tags || []).forEach(tg => tagSet.add(tg)));
    (proj.notes || []).forEach(n => (n.tags || []).forEach(tg => tagSet.add(tg)));
    (proj.files || []).forEach(f => (f.tags || []).forEach(tg => tagSet.add(tg)));
    (proj.calendar || []).forEach(ev => (ev.tags || []).forEach(tg => tagSet.add(tg)));
  }

  if (trigger === "#") {
    tagSet.forEach(tg => push({
      type: "tag",
      id: tg,
      kind: "Tag",
      icon: svgIcon("tags", 13),
      label: tg,
      sub: "Tag / Fase",
      insert: `#${tg}`
    }));
    return out.slice(0, limit);
  }

  // 0. @all — notifica toda a equipe (sempre disponível)
  push({
    type: "member",
    id: "__all",
    kind: "Membro",
    icon: svgIcon("users", 13),
    label: "all",
    sub: "Toda a equipe • notificação geral",
    insert: "@all"
  });

  // 1. AI Bots / Profiles
  const aiProfiles = store.state.settings?.aiProfiles || [];
  aiProfiles.forEach(prof => {
    if (!prof?.name) return;
    push({
      type: "bot",
      id: prof.id || prof.name,
      kind: "Agente IA",
      icon: svgIcon("bot", 13),
      label: prof.name,
      sub: prof.model ? `Agente • ${prof.model}` : "Agente IA",
      insert: `@${prof.name}`
    });
  });
  const myBot = collab.getMyBot?.();
  if (myBot?.name && myBot.enabled !== false) {
    push({
      type: "bot",
      id: myBot.id || myBot.name,
      kind: "Agente IA",
      icon: svgIcon("bot", 13),
      label: myBot.name,
      sub: "Bot local",
      insert: `@${myBot.name}`
    });
  }
  for (const p of collab.peers.values()) {
    if (p.bot?.name && p.bot.enabled !== false) {
      push({
        type: "bot",
        id: p.bot.id || p.bot.name,
        kind: "Agente IA",
        icon: svgIcon("bot", 13),
        label: p.bot.name,
        sub: `Bot de ${p.user?.name || "Colab"}`,
        insert: `@${p.bot.name}`
      });
    }
  }

  // 2. Team Members (self + online peers + project team members)
  if (store.session?.name) {
    push({
      type: "member",
      id: store.session.sessionId || store.session.name,
      kind: "Membro",
      icon: svgIcon("user", 13),
      label: store.session.name,
      sub: "Você",
      insert: `@${store.session.name}`
    });
  }
  for (const [pid, p] of collab.peers.entries()) {
    if (p.user?.name) {
      push({
        type: "member",
        id: pid,
        kind: "Membro",
        icon: svgIcon("user", 13),
        label: p.user.name,
        sub: "Online na sala",
        insert: `@${p.user.name}`
      });
    }
  }
  if (proj?.team?.members) {
    proj.team.members.forEach(m => {
      if (!m?.name) return;
      push({
        type: "member",
        id: m.id || m.name,
        kind: "Membro",
        icon: svgIcon("user", 13),
        label: m.name,
        sub: m.role || "Equipe",
        insert: `@${m.name}`
      });
    });
  }

  if (proj) {
    // 3. Tasks
    (proj.tasks || []).forEach(t => {
      if (!t?.title) return;
      const lbl = t.id ? `${t.id} — ${t.title}` : t.title;
      push({
        type: "task",
        id: t.id || t.title,
        kind: "Tarefa",
        icon: svgIcon("tasks", 13),
        label: lbl,
        sub: t.phase || t.status || "Tarefa",
        insert: `@[task:${t.id || ""}|${lbl}]`
      });
    });

    // 4. Financial Ledger items (ledger + workbook sheets deduped)
    const finItems = [];
    const seenFin = new Set();
    const addFin = (f) => {
      if (!f) return;
      const fid = f.id || `${f.desc || f.category}-${f.amount}-${f.date || ""}`;
      if (seenFin.has(fid)) return;
      seenFin.add(fid);
      finItems.push(f);
    };
    (proj.finance?.ledger || []).forEach(addFin);
    (proj.finance?.workbooks || []).forEach(wb => {
      (wb.sheets || []).forEach(sh => (sh.rows || []).forEach(addFin));
    });
    finItems.forEach(f => {
      const desc = f.desc || f.category || "Lançamento";
      const valStr = fmtBRL(f.amount || 0);
      const lbl = `${desc} (${valStr})`;
      push({
        type: "finance",
        id: f.id || desc,
        kind: "Financeiro",
        icon: svgIcon("finance", 13),
        label: lbl,
        sub: f.category || f.payer || (Number(f.amount) >= 0 ? "Entrada" : "Saída"),
        insert: `@[finance:${f.id || ""}|${lbl}]`
      });
    });

    // 5. CRM Contacts
    (proj.crm || []).forEach(c => {
      if (!c?.name) return;
      push({
        type: "crm",
        id: c.id || c.name,
        kind: "Contato",
        icon: svgIcon("crm", 13),
        label: c.name,
        sub: c.category || "CRM",
        insert: `@${c.name}`
      });
    });

    // 6. Calendar Events
    (proj.calendar || []).forEach(ev => {
      if (!ev?.title) return;
      push({
        type: "calendar",
        id: ev.id || ev.title,
        kind: "Evento",
        icon: svgIcon("calendar", 13),
        label: ev.title,
        sub: [ev.date, ev.time].filter(Boolean).join(" ") || "Calendário",
        insert: `@[calendar:${ev.id || ""}|${ev.title}]`
      });
    });

    // 7. Notes
    (proj.notes || []).forEach(n => {
      if (!n?.title) return;
      push({
        type: "note",
        id: n.id || n.title,
        kind: "Nota",
        icon: svgIcon("notes", 13),
        label: n.title,
        sub: n.category || "Nota",
        insert: `@[note:${n.id || ""}|${n.title}]`
      });
    });

    // 8. Files / Links
    (proj.files || []).forEach(f => {
      if (!f?.name) return;
      push({
        type: "file",
        id: f.id || f.name,
        kind: "Arquivo/Link",
        icon: svgIcon("files", 13),
        label: f.name,
        sub: f.category || "Arquivo",
        url: f.url || "",
        insert: f.url ? `@[${f.name}](${f.url})` : `@[file:${f.id || ""}|${f.name}]`
      });
    });

    // 9. Tags
    tagSet.forEach(tg => push({
      type: "tag",
      id: tg,
      kind: "Tag",
      icon: svgIcon("tags", 13),
      label: tg,
      sub: "Tag",
      insert: `#${tg}`
    }));
  }

  // Prioritize prefix matches when query is provided
  if (q) {
    out.sort((a, b) => {
      const aStart = a.label.toLowerCase().startsWith(q) ? 0 : 1;
      const bStart = b.label.toLowerCase().startsWith(q) ? 0 : 1;
      return aStart - bStart;
    });
  }

  return out.slice(0, limit);
}

function getMentionCandidates(trigger, query) {
  return collectMentionEntities(query, { trigger, limit: 12 });
}

function hidePopup() {
  if (popupEl) popupEl.style.display = "none";
  activeInput = null;
  activeStart = -1;
  currentItems = [];
}

function hidePopover() {
  if (popoverEl) popoverEl.classList.remove("open");
}

function insertMention(item) {
  if (!activeInput || activeStart < 0 || !item) return;
  const inp = activeInput;
  const pos = inp.selectionStart ?? inp.value.length;
  const before = inp.value.slice(0, activeStart);
  const after = inp.value.slice(pos);
  const text = item.insert + " ";
  inp.value = before + text + after;
  const nextPos = before.length + text.length;
  inp.focus();
  try { inp.setSelectionRange(nextPos, nextPos); } catch {}
  inp.dispatchEvent(new Event("input", { bubbles: true }));
  hidePopup();
}

function renderPopup(inp) {
  if (!popupEl) {
    popupEl = document.createElement("div");
    popupEl.className = "mention-popup glass-strong";
    document.body.appendChild(popupEl);
  }
  if (!currentItems.length) { hidePopup(); return; }

  const rect = inp.getBoundingClientRect();
  popupEl.style.display = "flex";
  popupEl.style.left = `${Math.min(window.innerWidth - 320, Math.max(10, rect.left + 12))}px`;
  const topBelow = rect.bottom + 4;
  popupEl.style.top = topBelow + 240 > window.innerHeight ? `${Math.max(10, rect.top - 244)}px` : `${topBelow}px`;

  popupEl.innerHTML = currentItems.map((it, idx) => `
    <button type="button" class="mention-item ${idx === selectedIdx ? "active" : ""}" data-midx="${idx}">
      <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${it.icon} <strong>${esc(it.label)}</strong></span>
      <span class="chip" style="font-size:9.5px;flex-shrink:0;">${esc(it.kind)}</span>
    </button>
  `).join("");

  popupEl.querySelectorAll("[data-midx]").forEach(btn => {
    btn.onmousedown = (e) => {
      e.preventDefault();
      insertMention(currentItems[Number(btn.dataset.midx)]);
    };
  });
}

function resolveAtKind(name) {
  const proj = store.getActiveProject();
  const low = String(name || "").toLowerCase();

  // @all nunca vira membro fictício
  if (low === "all" || low === "todos" || low === "equipe") {
    return { type: "member", id: "__all", kind: "Membro", insert: "@all" };
  }

  // Check AI profiles / bots
  const aiProf = (store.state.settings?.aiProfiles || []).find(p => (p.name || "").toLowerCase() === low);
  if (aiProf) return { type: "bot", id: aiProf.id || aiProf.name, kind: "Agente IA", insert: `@${aiProf.name}` };
  const myBot = collab.getMyBot?.();
  if (myBot && (myBot.name || "").toLowerCase() === low) {
    return { type: "bot", id: myBot.id || myBot.name, kind: "Agente IA", insert: `@${myBot.name}` };
  }

  // Members
  if (low === (store.session.name || "").toLowerCase()) {
    return { type: "member", id: store.session.sessionId || name, kind: "Membro", insert: `@${name}` };
  }
  for (const [pid, p] of collab.peers.entries()) {
    if ((p.user?.name || "").toLowerCase() === low) return { type: "member", id: pid, kind: "Membro", insert: `@${name}` };
    if ((p.bot?.name || "").toLowerCase() === low) return { type: "bot", id: p.bot.id || name, kind: "Agente IA", insert: `@${name}` };
  }

  if (proj) {
    const member = (proj.team?.members || []).find(m => (m.name || "").toLowerCase() === low);
    if (member) return { type: "member", id: member.id || member.name, kind: "Membro", insert: `@${member.name}` };
    const contact = (proj.crm || []).find(c => (c.name || "").toLowerCase() === low);
    if (contact) return { type: "crm", id: contact.id || contact.name, kind: "Contato", insert: `@${contact.name}` };
    const file = (proj.files || []).find(f => (f.name || "").toLowerCase() === low);
    if (file) return { type: "file", id: file.id || file.name, kind: "Arquivo/Link", insert: file.url ? `@[${file.name}](${file.url})` : `@${file.name}` };
    const task = (proj.tasks || []).find(t => (t.id || "").toLowerCase() === low || (t.title || "").toLowerCase() === low);
    if (task) return { type: "task", id: task.id || task.title, kind: "Tarefa", insert: `@[task:${task.id}|${task.title}]` };
    const note = (proj.notes || []).find(n => (n.id || "").toLowerCase() === low || (n.title || "").toLowerCase() === low);
    if (note) return { type: "note", id: note.id || note.title, kind: "Nota", insert: `@[note:${note.id}|${note.title}]` };
    const fin = (proj.finance?.ledger || []).find(f => (f.id || "").toLowerCase() === low || (f.desc || "").toLowerCase() === low);
    if (fin) return { type: "finance", id: fin.id || fin.desc, kind: "Financeiro", insert: `@[finance:${fin.id}|${fin.desc || fin.category}]` };
  }
  return { type: "member", id: name, kind: "Membro", insert: `@${name}` };
}

/**
 * Transforms plain text containing @mentions, @[type:id|label], @[file](url), and #tags / @#tags
 * into escaped HTML with interactive mention pills styled Bold + Underline WITHOUT the '@' prefix.
 */
export function renderMentionLinks(text) {
  if (!text) return "";
  let s = esc(text);

  // @[type:id|label] structured mentions (finance, task, calendar, note, file, crm, member, bot)
  s = s.replace(/@\[(finance|task|crm|calendar|note|file|member|bot|tag):([^|\]]*)\|([^\]]+)\]/g, (_m, type, id, label) => {
    const kind = kindFromType(type);
    const pillClass = getPillClass(type);
    return `<a class="mention-pill ${pillClass} rt-mention" data-mention-type="${type}" data-mention-id="${id}" data-mention-kind="${kind}" data-mention-label="${label}" href="#" tabindex="-1" style="font-weight:700;text-decoration:underline;text-underline-offset:2px;">${label}</a>`;
  });

  // @[Name](https://...) file mentions (NO '@' prefix)
  s = s.replace(/@\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) =>
    `<a class="mention-pill file rt-mention" data-mention-type="file" data-mention-id="${label}" data-mention-kind="Arquivo/Link" data-mention-label="${label}" data-mention-url="${url}" data-mention-insert="@[${label}](${url})" href="#" tabindex="-1" style="font-weight:700;text-decoration:underline;text-underline-offset:2px;">${label}</a>`
  );

  // @#tag or standalone #tag
  s = s.replace(/(^|\s)@?#([A-Za-zÀ-ÿ0-9_-]{1,32})/g, (_m, prefix, tag) =>
    `${prefix}<a class="mention-pill tag" data-mention-type="tag" data-mention-id="${tag}" data-mention-kind="Tag" data-mention-label="${tag}" data-mention-insert="#${tag}" href="#" tabindex="-1"><span class="mention-icon">🏷</span><strong>#${tag}</strong></a>`
  );

  // @name (avoid matching email addresses like user@domain.com) — rendered Bold + Underline WITHOUT '@' prefix
  s = s.replace(/(^|\s)@([A-Za-zÀ-ÿ0-9_.-]{1,32})/g, (_m, prefix, name) => {
    const info = resolveAtKind(name);
    const pillClass = getPillClass(info.type);
    return `${prefix}<a class="mention-pill ${pillClass} rt-mention" data-mention-type="${info.type}" data-mention-id="${esc(info.id)}" data-mention-kind="${info.kind}" data-mention-label="${name}" data-mention-insert="${esc(info.insert)}" href="#" tabindex="-1" style="font-weight:700;text-decoration:underline;text-underline-offset:2px;">${name}</a>`;
  });

  return s;
}

/**
 * Extracts ONLY the unique mention/tag pills from text or rich HTML (for summary bars in editors / overview).
 */
export function extractMentionPillsHtml(text) {
  if (!text) return "";
  const seen = new Set();
  const pills = [];
  const raw = String(text);

  // Extract from .rt-mention HTML spans if input is rich HTML
  for (const m of raw.matchAll(/data-mention-type="([^"]+)"[^>]*data-mention-id="([^"]*)"[^>]*>([^<]+)<\/span>/gi)) {
    const type = m[1];
    const id = m[2];
    const label = m[3];
    const key = `${type}:${(id || label).toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      const kind = kindFromType(type);
      pills.push(`<a class="mention-pill ${getPillClass(type)} rt-mention" data-mention-type="${esc(type)}" data-mention-id="${esc(id)}" data-mention-kind="${esc(kind)}" data-mention-label="${esc(label)}" href="#" tabindex="-1" style="font-weight:700;text-decoration:underline;text-underline-offset:2px;">${esc(label)}</a>`);
    }
  }

  for (const m of raw.matchAll(/@\[(finance|task|crm|calendar|note|file|member|bot|tag):([^|\]]*)\|([^\]]+)\]/g)) {
    const type = m[1], id = m[2], label = m[3];
    const key = `${type}:${(id || label).toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      const kind = kindFromType(type);
      pills.push(`<a class="mention-pill ${getPillClass(type)} rt-mention" data-mention-type="${esc(type)}" data-mention-id="${esc(id)}" data-mention-kind="${esc(kind)}" data-mention-label="${esc(label)}" href="#" tabindex="-1" style="font-weight:700;text-decoration:underline;text-underline-offset:2px;">${esc(label)}</a>`);
    }
  }

  for (const m of raw.matchAll(/@\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g)) {
    const key = `file:${m[1].toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      pills.push(`<a class="mention-pill file rt-mention" data-mention-type="file" data-mention-id="${esc(m[1])}" data-mention-kind="Arquivo/Link" data-mention-label="${esc(m[1])}" data-mention-url="${esc(m[2])}" data-mention-insert="@[${esc(m[1])}](${esc(m[2])})" href="#" tabindex="-1" style="font-weight:700;text-decoration:underline;text-underline-offset:2px;">${esc(m[1])}</a>`);
    }
  }

  for (const m of raw.matchAll(/(?:^|\s)@?#([A-Za-zÀ-ÿ0-9_-]{1,32})/g)) {
    const key = `tag:${m[1].toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      pills.push(`<a class="mention-pill tag" data-mention-type="tag" data-mention-id="${esc(m[1])}" data-mention-kind="Tag" data-mention-label="${esc(m[1])}" data-mention-insert="#${esc(m[1])}" href="#" tabindex="-1"><span class="mention-icon">🏷</span><strong>#${esc(m[1])}</strong></a>`);
    }
  }

  for (const m of raw.matchAll(/(?:^|\s)@([A-Za-zÀ-ÿ0-9_.-]{1,32})/g)) {
    const key = `at:${m[1].toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      const info = resolveAtKind(m[1]);
      pills.push(`<a class="mention-pill ${getPillClass(info.type)} rt-mention" data-mention-type="${info.type}" data-mention-id="${esc(info.id)}" data-mention-kind="${info.kind}" data-mention-label="${esc(m[1])}" data-mention-insert="${esc(info.insert)}" href="#" tabindex="-1" style="font-weight:700;text-decoration:underline;text-underline-offset:2px;">${esc(m[1])}</a>`);
    }
  }

  return pills.join(" ");
}

function navigateSafely(mod, targetId = null, options = {}) {
  if (typeof window.navigateTo === "function") {
    window.navigateTo(mod, targetId, options);
  } else {
    store.state.activeModule = mod;
    store.save(false);
  }
}

function highlightSelectorDelayed(selectors) {
  setTimeout(() => {
    for (const sel of selectors) {
      try {
        const el = document.querySelector(sel);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          el.classList.add("collab-ping");
          setTimeout(() => el.classList.remove("collab-ping"), 1800);
          return;
        }
      } catch {}
    }
  }, 110);
}

export function showMentionPopover(element) {
  hidePopover();
  if (!element) return;

  if (!popoverEl) {
    popoverEl = document.createElement("div");
    popoverEl.className = "mention-popover glass-strong";
    document.body.appendChild(popoverEl);
  }

  const rawType = element.dataset.mentionType || "";
  const rawKind = element.dataset.mentionKind || "";
  const id = element.dataset.mentionId || "";
  const label = element.dataset.mentionLabel || element.textContent?.trim() || "";
  const insert = element.dataset.mentionInsert || "";
  const explicitUrl = element.dataset.mentionUrl || "";

  let type = rawType;
  if (!type) {
    if (rawKind === "Contato") type = "crm";
    else if (rawKind === "Tag") type = "tag";
    else if (rawKind === "Arquivo/Link") type = "file";
    else if (rawKind === "Financeiro") type = "finance";
    else if (rawKind === "Tarefa") type = "task";
    else if (rawKind === "Evento") type = "calendar";
    else if (rawKind === "Nota") type = "note";
    else if (rawKind === "Agente IA") type = "bot";
    else type = "member";
  }

  const kind = rawKind || kindFromType(type);
  const icon = getPillIcon(type);
  const proj = store.getActiveProject();

  let bodyText = "Referência do projeto";
  let actionHandler = null;

  switch (type) {
    case "member":
      if (id === "__all" || label.toLowerCase() === "all") {
        bodyText = "Toda a equipe — notifica todos os membros conectados";
        actionHandler = () => {
          collab.sendCallHere({ module: "team", targetId: null, label: "@all", to: ["all"] });
          navigateSafely("team");
        };
        break;
      }
      bodyText = "Membro da equipe — abrir aba Equipe";
      actionHandler = () => navigateSafely("team");
      break;
    case "bot":
      bodyText = "Agente de IA — abrir em Mensagens";
      actionHandler = () => navigateSafely("ai");
      break;
    case "task": {
      const t = proj?.tasks?.find(x => x.id === id);
      bodyText = t
        ? `Tarefa ${t.id} • Status: ${t.status || "todo"} • Prioridade: ${t.priority || "Média"}`
        : "Tarefa do projeto — abrir em Tarefas & Kanban";
      actionHandler = () => {
        navigateSafely("tasks", id ? `task-${id}` : null);
        if (id) highlightSelectorDelayed([`[data-collab-id="task-${CSS.escape(id)}"]`, `[data-task-id="${CSS.escape(id)}"]`]);
      };
      break;
    }
    case "finance": {
      const f = proj?.finance?.ledger?.find(x => x.id === id);
      bodyText = f
        ? `Lançamento financeiro • ${fmtBRL(f.amount || 0)}${f.date ? ` • ${f.date}` : ""}`
        : "Lançamento financeiro — abrir em Gestão Financeira";
      actionHandler = () => {
        navigateSafely("finance", id ? `fin-${id}` : null);
        if (id) highlightSelectorDelayed([`[data-collab-id="fin-${CSS.escape(id)}"]`, `[data-fin-id="${CSS.escape(id)}"]`, `[data-row-id="${CSS.escape(id)}"]`]);
      };
      break;
    }
    case "crm":
      bodyText = "Contato cadastrado no CRM";
      actionHandler = () => navigateSafely("crm", id ? `crm-${id}` : null, { crmSearch: label });
      break;
    case "calendar":
      bodyText = "Marco / Evento no Calendário";
      actionHandler = () => {
        navigateSafely("calendar", id ? `cal-${id}` : null);
        if (id) highlightSelectorDelayed([`[data-collab-id="cal-${CSS.escape(id)}"]`, `[data-ev-id="${CSS.escape(id)}"]`]);
      };
      break;
    case "note": {
      const n = proj?.notes?.find(x => x.id === id || (x.title || "").toLowerCase() === label.toLowerCase());
      const targetNoteId = n?.id || id;
      bodyText = n
        ? `Anotação • ${n.category || "Geral"}${n.updatedAt ? ` • ${n.updatedAt}` : ""}`
        : "Anotação do projeto — abrir em Notas";
      actionHandler = () => {
        navigateSafely("notes", targetNoteId ? `note-item-${targetNoteId}` : null, { noteId: targetNoteId });
        if (targetNoteId) {
          highlightSelectorDelayed([
            `[data-nid="${CSS.escape(targetNoteId)}"]`,
            `[data-collab-id="note-item-${CSS.escape(targetNoteId)}"]`
          ]);
        }
      };
      break;
    }
    case "tag":
      bodyText = "Tag / Fase do projeto — abrir no Gerenciador de Tags";
      actionHandler = () => {
        import("./modules/tags.js").then(m => {
          if (typeof m.focusTagInManager === "function") m.focusTagInManager(label);
          else navigateSafely("tags");
        }).catch(() => navigateSafely("tags"));
      };
      break;
    case "file": {
      bodyText = "Arquivo ou link anexado";
      actionHandler = () => {
        const match = insert.match(/@\[([^\]]+)\]\(([^)]+)\)/);
        const fileRec = proj?.files?.find(x => x.id === id || x.name === label);
        const targetUrl = explicitUrl || match?.[2] || fileRec?.url || "";
        if (targetUrl && /^https?:\/\//i.test(targetUrl)) {
          if (window.electronAPI?.openExternal) window.electronAPI.openExternal(targetUrl);
          else window.open(targetUrl, "_blank", "noopener");
        } else {
          navigateSafely("files", id ? `file-${id}` : null);
        }
      };
      break;
    }
  }

  popoverEl.innerHTML = `
    <div class="mention-popover-header">
      <span class="icon">${icon}</span>
      <span class="label">${esc(label)}</span>
      <span class="kind">${esc(kind)}</span>
    </div>
    <div class="mention-popover-body">${esc(bodyText)}</div>
    <div class="mention-popover-actions">
      <button type="button" class="btn btn-sm btn-neon" id="popoverAction">Ver mais →</button>
      <button type="button" class="btn btn-sm btn-ghost" id="popoverClose">Fechar</button>
    </div>
  `;

  popoverEl.querySelector("#popoverAction").onclick = () => {
    if (actionHandler) actionHandler();
    hidePopover();
  };
  popoverEl.querySelector("#popoverClose").onclick = hidePopover;

  popoverEl.classList.add("open");
  const rect = element.getBoundingClientRect();
  const pw = popoverEl.offsetWidth || 260;
  const ph = popoverEl.offsetHeight || 130;
  const left = Math.max(10, Math.min(window.innerWidth - pw - 10, rect.left));
  const top = rect.bottom + ph + 12 > window.innerHeight
    ? Math.max(10, rect.top - ph - 8)
    : rect.bottom + 8;
  popoverEl.style.left = `${left}px`;
  popoverEl.style.top = `${top}px`;
}

export function initMentionsEngine() {
  if (initialized) return;
  initialized = true;

  document.addEventListener("input", (e) => {
    const el = e.target;
    if (!el || !el.matches?.("[data-mentions]")) return;
    if (el.isContentEditable) return; // Rich text handles its own inline @ popup
    const pos = el.selectionStart ?? el.value.length;
    const slice = el.value.slice(0, pos);
    const match = slice.match(/(^|\s)([@#])([^\s@#]{0,24})$/);
    if (!match) { hidePopup(); return; }
    const trigger = match[2];
    const query = match[3];
    activeInput = el;
    activeStart = pos - query.length - 1;
    selectedIdx = 0;
    currentItems = getMentionCandidates(trigger, query);
    renderPopup(el);
  });

  document.addEventListener("keydown", (e) => {
    if (!popupEl || popupEl.style.display === "none" || !currentItems.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); selectedIdx = (selectedIdx + 1) % currentItems.length; renderPopup(activeInput); }
    else if (e.key === "ArrowUp") { e.preventDefault(); selectedIdx = (selectedIdx - 1 + currentItems.length) % currentItems.length; renderPopup(activeInput); }
    else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); insertMention(currentItems[selectedIdx]); }
    else if (e.key === "Escape") { hidePopup(); }
  });

  document.addEventListener("click", (e) => {
    const pill = e.target.closest(".mention-pill, .rt-mention");
    if (pill) {
      e.preventDefault();
      e.stopPropagation();
      showMentionPopover(pill);
      return;
    }
    if (popoverEl && !popoverEl.contains(e.target)) hidePopover();
    if (popupEl && !popupEl.contains(e.target) && e.target !== activeInput) hidePopup();
  });
}
