import { store } from "../store.js";
import { esc, fmtBRL } from "../utils/helpers.js";
import { svgIcon } from "../utils/icons.js";
import { openFloatingWindow, closeFloatingWindow } from "../utils/window-manager.js";
import { extractTagsFromRichText } from "../utils/calendar-grid.js";

let tgSearch = "";
let tgType = "";
let tgView = "cards"; // "cards" | "list" | "table"
const selectedTagKeys = new Set();

const TYPE_META = {
  phase: { label: "Fase", cls: "chip-blue", defaultColor: "#38bdf8" },
  owner: { label: "Responsável", cls: "chip-cyan", defaultColor: "#00f0b5" },
  tag:   { label: "Tag Geral", cls: "chip-purple", defaultColor: "#a855f7" }
};

const TAG_COLOR_PALETTE = [
  "#a855f7",
  "#00f0b5",
  "#38bdf8",
  "#f59e0b",
  "#ec4899",
  "#22c55e",
  "#6366f1",
  "#fb7185",
  "#14b8a6",
  "#eab308"
];

const MODULE_DEFS = [
  { id: "all",      label: "Todos",      icon: svgIcon("sparkles", 12) },
  { id: "tasks",    label: "Tarefas",    icon: svgIcon("tasks", 12) },
  { id: "crm",      label: "CRM",        icon: svgIcon("crm", 12) },
  { id: "notes",    label: "Notas",      icon: svgIcon("notes", 12) },
  { id: "files",    label: "Arquivos",   icon: svgIcon("files", 12) },
  { id: "calendar", label: "Calendário", icon: svgIcon("calendar", 12) },
  { id: "finance",  label: "Finanças",   icon: svgIcon("finance", 12) },
  { id: "team",     label: "Mural",      icon: svgIcon("mindmap", 12) }
];

const MODULE_META = Object.fromEntries(MODULE_DEFS.map(m => [m.id, m]));

function sanitizeHexColor(raw, fallback = "#a855f7") {
  const s = String(raw || "").trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return ("#" + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
  }
  return fallback;
}

function deterministicColor(type, name) {
  if (type === "phase") return TYPE_META.phase.defaultColor;
  if (type === "owner") return TYPE_META.owner.defaultColor;
  let hash = 0;
  const str = String(name || "");
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return TAG_COLOR_PALETTE[Math.abs(hash) % TAG_COLOR_PALETTE.length];
}

function parseTagKey(key) {
  const s = String(key || "");
  const idx = s.indexOf("::");
  if (idx < 0) return { type: "tag", name: s };
  return { type: s.slice(0, idx) || "tag", name: s.slice(idx + 2) };
}

function encodeWinId(key) {
  return "tag-detail-" + String(key || "").replace(/[^a-zA-Z0-9_-]/g, (ch) => "_" + ch.charCodeAt(0).toString(16));
}

function stripHtml(raw) {
  return String(raw || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(str) {
  return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractInlineHashtags(text) {
  return extractTagsFromRichText(text);
}

function getAllFinanceRows(proj) {
  const rows = [];
  const seen = new Set();
  const pushRow = (r, sheetName = "") => {
    if (!r || typeof r !== "object") return;
    const id = r.id || `${sheetName}-${rows.length}`;
    if (seen.has(id)) return;
    seen.add(id);
    rows.push(r);
  };
  (proj.finance?.ledger || []).forEach(r => pushRow(r));
  (proj.finance?.workbooks || []).forEach(wb => {
    (wb.sheets || []).forEach(sh => {
      (sh.rows || []).forEach(r => pushRow(r, sh.name || ""));
    });
  });
  return rows;
}

function getAllBoardNodes(proj) {
  const nodes = proj.team?.board?.nodes;
  const stickies = proj.team?.board?.stickies;
  if (Array.isArray(nodes) && nodes.length) return nodes;
  if (Array.isArray(stickies) && stickies.length) return stickies;
  return Array.isArray(nodes) ? nodes : [];
}

function readStoredTagEntries(proj) {
  const entries = [];
  if (Array.isArray(proj.customTags)) {
    for (const c of proj.customTags) {
      if (!c) continue;
      if (typeof c === "string") {
        entries.push({ type: "tag", name: c, color: "" });
      } else if (c.name) {
        entries.push({ type: c.type || "tag", name: c.name, color: c.color || "" });
      }
    }
  }
  if (Array.isArray(proj.tags)) {
    for (const t of proj.tags) {
      if (!t) continue;
      if (typeof t === "string") {
        entries.push({ type: "tag", name: t, color: "" });
      } else if (t.name) {
        entries.push({ type: t.type || "tag", name: t.name, color: t.color || "" });
      }
    }
  }
  return entries;
}

export function focusTagInManager(tagName) {
  tgSearch = String(tagName || "").trim();
  tgType = "";
  store.state.activeModule = "tags";
  store.save(false);
}

/**
 * Collects all tags, phases, and owners across ALL project modules:
 * Tasks, CRM, Notes, Files, Calendar, Finance (ledger + workbooks), and Team Mural/Mindmap.
 * Returns objects containing { key, type, name, color, count, refs } for full compatibility
 * with overview-cards.js and tags UI.
 */
export function collectAllTags(proj) {
  if (!proj) return [];
  const map = new Map();
  const caseLookup = new Map(); // `${type}::${lowerName}` -> canonical key

  const ensureEntry = (type, name, explicitColor = "") => {
    const clean = String(name || "").trim();
    if (!clean) return null;
    const t = type || "tag";
    const ciKey = `${t}::${clean.toLowerCase()}`;
    let key = caseLookup.get(ciKey);
    if (!key) {
      key = `${t}::${clean}`;
      caseLookup.set(ciKey, key);
    }
    if (!map.has(key)) {
      const color = explicitColor
        ? sanitizeHexColor(explicitColor, deterministicColor(t, clean))
        : deterministicColor(t, clean);
      map.set(key, {
        key,
        type: t,
        name: clean,
        color,
        count: 0,
        refs: [],
        _refKeys: new Set()
      });
    } else if (explicitColor) {
      const existing = map.get(key);
      existing.color = sanitizeHexColor(explicitColor, existing.color);
    }
    return map.get(key);
  };

  const addRef = (type, name, ref) => {
    const entry = ensureEntry(type, name);
    if (!entry || !ref) return;
    const dedupeKey = `${ref.moduleId}:${ref.itemId}`;
    if (entry._refKeys.has(dedupeKey)) return;
    entry._refKeys.add(dedupeKey);
    entry.refs.push(ref);
    entry.count = entry.refs.length;
  };

  // 1. Registered custom tags / proj.tags (preserve user-selected colors)
  readStoredTagEntries(proj).forEach(c => {
    ensureEntry(c.type || "tag", c.name, c.color || "");
  });

  // 2. Tarefas (tasks)
  (proj.tasks || []).forEach(t => {
    if (!t) return;
    const title = t.title || t.id || "Tarefa";
    const sub = [t.id, t.priority, t.done ? "Concluída" : (t.status || "Aberta")].filter(Boolean).join(" • ");
    const baseRef = {
      moduleId: "tasks",
      module: "Tarefas",
      icon: "☑",
      itemId: t.id,
      collabId: `task-${t.id}`,
      title,
      subtitle: sub,
      label: `${t.id || ""} — ${title}`.replace(/^ — /, "")
    };

    const phs = Array.isArray(t.phases) && t.phases.length ? t.phases : (t.phase ? [t.phase] : []);
    phs.forEach(p => addRef("phase", p, { ...baseRef, matchField: "phase" }));

    const ows = Array.isArray(t.owners) && t.owners.length
      ? t.owners
      : (t.owner ? String(t.owner).split(/[,/]/).map(s => s.trim()).filter(Boolean) : []);
    ows.forEach(o => addRef("owner", o, { ...baseRef, matchField: "owner" }));

    (t.tags || []).forEach(tg => addRef("tag", tg, { ...baseRef, matchField: "tags" }));
    extractInlineHashtags(`${t.title || ""} ${t.notes || ""}`).forEach(tg => {
      addRef("tag", tg, { ...baseRef, matchField: "text" });
    });
  });

  // 3. Contatos (crm)
  (proj.crm || []).forEach(c => {
    if (!c) return;
    const title = c.name || c.id || "Contato";
    const sub = [c.category, c.status, c.email || c.phone].filter(Boolean).join(" • ");
    const baseRef = {
      moduleId: "crm",
      module: "CRM",
      icon: "☎",
      itemId: c.id,
      collabId: `crm-${c.id}`,
      title,
      subtitle: sub,
      label: title
    };
    (c.tags || []).forEach(tg => addRef("tag", tg, { ...baseRef, matchField: "tags" }));
    extractInlineHashtags(`${c.name || ""} ${c.notes || ""}`).forEach(tg => {
      addRef("tag", tg, { ...baseRef, matchField: "text" });
    });
  });

  // 4. Notas (notes)
  (proj.notes || []).forEach(n => {
    if (!n) return;
    const title = n.title || "Nota sem título";
    const sub = [n.category, n.updatedAt].filter(Boolean).join(" • ");
    const baseRef = {
      moduleId: "notes",
      module: "Notas",
      icon: "📝",
      itemId: n.id,
      collabId: `note-item-${n.id}`,
      title,
      subtitle: sub,
      label: title
    };
    (n.tags || []).forEach(tg => addRef("tag", tg, { ...baseRef, matchField: "tags" }));
    extractInlineHashtags(`${n.title || ""} ${n.content || ""} ${n.body || ""}`).forEach(tg => {
      addRef("tag", tg, { ...baseRef, matchField: "text" });
    });
  });

  // 5. Arquivos / Links (files)
  (proj.files || []).forEach(f => {
    if (!f) return;
    const title = f.name || f.id || "Arquivo / Link";
    const sub = [f.category, f.url].filter(Boolean).join(" • ");
    const baseRef = {
      moduleId: "files",
      module: "Arquivos",
      icon: "⌘",
      itemId: f.id,
      collabId: `file-${f.id}`,
      title,
      subtitle: sub,
      label: title
    };
    (f.tags || []).forEach(tg => addRef("tag", tg, { ...baseRef, matchField: "tags" }));
    extractInlineHashtags(`${f.name || ""} ${f.notes || ""}`).forEach(tg => {
      addRef("tag", tg, { ...baseRef, matchField: "text" });
    });
  });

  // 6. Calendário (calendar)
  (proj.calendar || []).forEach(ev => {
    if (!ev) return;
    const title = ev.title || ev.id || "Marco";
    const timeRange = ev.time ? (ev.endTime ? `${ev.time}–${ev.endTime}` : ev.time) : "";
    const sub = [ev.date, timeRange, ev.category].filter(Boolean).join(" • ");
    const baseRef = {
      moduleId: "calendar",
      module: "Calendário",
      icon: "▦",
      itemId: ev.id,
      collabId: `calev-${ev.id}`,
      title,
      subtitle: sub,
      label: ev.date ? `${ev.date} — ${title}` : title
    };
    if (ev.phase) addRef("phase", ev.phase, { ...baseRef, matchField: "phase" });
    (ev.tags || []).forEach(tg => addRef("tag", tg, { ...baseRef, matchField: "tags" }));
    extractInlineHashtags(`${ev.title || ""} ${ev.notes || ""}`).forEach(tg => {
      addRef("tag", tg, { ...baseRef, matchField: "text" });
    });
  });

  // 7. Lançamentos Financeiros (finance ledger + workbooks)
  getAllFinanceRows(proj).forEach(f => {
    const title = f.desc || f.category || f.id || "Lançamento";
    const sub = [f.date, f.payer || f.paidBy, f.ref].filter(Boolean).join(" • ");
    const amount = Number(f.amount || 0);
    const baseRef = {
      moduleId: "finance",
      module: "Financeiro",
      icon: "◆",
      itemId: f.id,
      collabId: `fin-${f.id}`,
      title,
      subtitle: sub,
      amount,
      label: `${f.id || ""} — ${title}`.replace(/^ — /, "")
    };
    (f.tags || []).forEach(tg => addRef("tag", tg, { ...baseRef, matchField: "tags" }));
    extractInlineHashtags(`${f.desc || ""} ${f.notes || ""}`).forEach(tg => {
      addRef("tag", tg, { ...baseRef, matchField: "text" });
    });
  });

  // 8. Mural / Mindmap (team.board.nodes)
  getAllBoardNodes(proj).forEach(nd => {
    if (!nd) return;
    const plain = stripHtml(nd.title || nd.text || nd.html || "");
    const title = plain.slice(0, 64) || "Post-it no Mural";
    const baseRef = {
      moduleId: "team",
      module: "Mural / Mindmap",
      icon: "📌",
      itemId: nd.id,
      collabId: `sticky-${nd.id}`,
      title,
      subtitle: "Mural & Mind Map",
      label: title
    };
    (nd.tags || []).forEach(tg => addRef("tag", tg, { ...baseRef, matchField: "tags" }));
    extractInlineHashtags(`${nd.title || ""} ${nd.text || ""} ${nd.html || ""}`).forEach(tg => {
      addRef("tag", tg, { ...baseRef, matchField: "text" });
    });
  });

  return Array.from(map.values())
    .map(({ _refKeys, ...rest }) => rest)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "pt-BR"));
}

function setTagColor(proj, type, name, newColor) {
  const safe = sanitizeHexColor(newColor, deterministicColor(type, name));
  proj.customTags = Array.isArray(proj.customTags) ? proj.customTags : [];
  const lower = name.toLowerCase();
  const existing = proj.customTags.find(c => (c.type || "tag") === type && String(c.name || "").toLowerCase() === lower);
  if (existing) {
    existing.color = safe;
  } else {
    proj.customTags.push({ type, name, color: safe });
  }
  if (Array.isArray(proj.tags)) {
    proj.tags = proj.tags.map(t => {
      if (t && typeof t === "object" && String(t.name || "").toLowerCase() === lower && (t.type || "tag") === type) {
        return { ...t, color: safe };
      }
      return t;
    });
  }
  store.save(true);
}

function replaceHashtagInText(text, oldName, newName) {
  if (!text || typeof text !== "string") return text;
  let out = text;
  // Update rich-text <span data-mention-type="tag" ...> spans
  if (out.includes("data-mention-type")) {
    const escapedOld = escapeRegExp(oldName);
    const mentionSpanRx = new RegExp(
      `<span\\b[^>]*data-mention-type=["']tag["'][^>]*data-mention-(?:label|id)=["']#?${escapedOld}["'][^>]*>[\\s\\S]*?<\\/span>`,
      "gi"
    );
    if (!newName) {
      out = out.replace(mentionSpanRx, "");
    } else {
      out = out.replace(mentionSpanRx, (match) =>
        match
          .replace(/(data-mention-id=["'])#?[^"']+(["'])/i, `$1${esc(newName)}$2`)
          .replace(/(data-mention-label=["'])#?[^"']+(["'])/i, `$1${esc(newName)}$2`)
          .replace(/>[^<]*<\/span>$/i, `>${esc(newName)}</span>`)
      );
    }
  }
  if (!out.includes("#")) return out;
  const rx = new RegExp(`(^|[\\s([{"',;:!?])#${escapeRegExp(oldName)}(?![A-Za-zÀ-ÿ0-9_-])`, "gi");
  if (!newName) {
    return out.replace(rx, "$1").replace(/[ \t]{2,}/g, " ");
  }
  return out.replace(rx, `$1#${newName}`);
}

function renameTagGlobally(proj, type, oldName, newName) {
  const clean = String(newName || "").trim();
  if (!clean || clean === oldName) return false;
  const oldLow = oldName.toLowerCase();
  const isMatch = (v) => String(v || "").trim().toLowerCase() === oldLow;

  proj.customTags = (proj.customTags || []).map(c =>
    (c && (c.type || "tag") === type && isMatch(c.name)) ? { ...c, name: clean } : c
  );
  if (Array.isArray(proj.tags)) {
    proj.tags = proj.tags.map(t => {
      if (typeof t === "string" && type === "tag" && isMatch(t)) return clean;
      if (t && typeof t === "object" && (t.type || "tag") === type && isMatch(t.name)) return { ...t, name: clean };
      return t;
    });
  }

  if (type === "phase") {
    (proj.tasks || []).forEach(t => {
      const phs = Array.isArray(t.phases) && t.phases.length ? t.phases : (t.phase ? [t.phase] : []);
      t.phases = [...new Set(phs.map(p => isMatch(p) ? clean : p))];
      t.phase = t.phases[0] || "Geral";
    });
  } else if (type === "owner") {
    (proj.tasks || []).forEach(t => {
      const ows = Array.isArray(t.owners) && t.owners.length
        ? t.owners
        : (t.owner ? String(t.owner).split(/[,/]/).map(s => s.trim()).filter(Boolean) : []);
      t.owners = [...new Set(ows.map(o => isMatch(o) ? clean : o))];
      t.owner = t.owners.join(", ");
    });
  } else {
    const renameArr = (arr) => [...new Set((arr || []).map(x => isMatch(x) ? clean : x))];
    (proj.tasks || []).forEach(t => {
      if (Array.isArray(t.tags)) t.tags = renameArr(t.tags);
      if (t.notes) t.notes = replaceHashtagInText(t.notes, oldName, clean);
    });
    getAllFinanceRows(proj).forEach(f => {
      if (Array.isArray(f.tags)) f.tags = renameArr(f.tags);
      if (f.notes) f.notes = replaceHashtagInText(f.notes, oldName, clean);
    });
    (proj.crm || []).forEach(c => {
      if (Array.isArray(c.tags)) c.tags = renameArr(c.tags);
      if (c.notes) c.notes = replaceHashtagInText(c.notes, oldName, clean);
    });
    (proj.notes || []).forEach(n => {
      if (Array.isArray(n.tags)) n.tags = renameArr(n.tags);
      if (n.content) n.content = replaceHashtagInText(n.content, oldName, clean);
      if (n.body) n.body = replaceHashtagInText(n.body, oldName, clean);
    });
    (proj.files || []).forEach(f => {
      if (Array.isArray(f.tags)) f.tags = renameArr(f.tags);
      if (f.notes) f.notes = replaceHashtagInText(f.notes, oldName, clean);
    });
    (proj.calendar || []).forEach(ev => {
      if (Array.isArray(ev.tags)) ev.tags = renameArr(ev.tags);
      if (ev.notes) ev.notes = replaceHashtagInText(ev.notes, oldName, clean);
    });
    getAllBoardNodes(proj).forEach(nd => {
      if (Array.isArray(nd.tags)) nd.tags = renameArr(nd.tags);
      if (nd.text) nd.text = replaceHashtagInText(nd.text, oldName, clean);
      if (nd.html) nd.html = replaceHashtagInText(nd.html, oldName, clean);
    });
  }

  store.save(true);
  return true;
}

function removeSingleTagFromProject(proj, type, name) {
  const low = String(name || "").trim().toLowerCase();
  const isMatch = (v) => String(v || "").trim().toLowerCase() === low;

  if (Array.isArray(proj.customTags)) {
    proj.customTags = proj.customTags.filter(c => !(c && (c.type || "tag") === type && isMatch(c.name)));
  }
  if (Array.isArray(proj.tags)) {
    proj.tags = proj.tags.filter(t => {
      if (typeof t === "string") return !(type === "tag" && isMatch(t));
      if (t && typeof t === "object") return !((t.type || "tag") === type && isMatch(t.name));
      return true;
    });
  }

  if (type === "phase") {
    (proj.tasks || []).forEach(t => {
      const phs = Array.isArray(t.phases) ? t.phases : (t.phase ? [t.phase] : []);
      t.phases = phs.filter(p => !isMatch(p));
      t.phase = t.phases[0] || "Geral";
    });
  } else if (type === "owner") {
    (proj.tasks || []).forEach(t => {
      const ows = Array.isArray(t.owners)
        ? t.owners
        : (t.owner ? String(t.owner).split(/[,/]/).map(s => s.trim()).filter(Boolean) : []);
      t.owners = ows.filter(o => !isMatch(o));
      t.owner = t.owners.join(", ");
    });
  } else {
    (proj.tasks || []).forEach(t => {
      if (Array.isArray(t.tags)) t.tags = t.tags.filter(x => !isMatch(x));
      if (t.notes) t.notes = replaceHashtagInText(t.notes, name, "");
    });
    getAllFinanceRows(proj).forEach(f => {
      if (Array.isArray(f.tags)) f.tags = f.tags.filter(x => !isMatch(x));
      if (f.notes) f.notes = replaceHashtagInText(f.notes, name, "");
    });
    (proj.crm || []).forEach(c => {
      if (Array.isArray(c.tags)) c.tags = c.tags.filter(x => !isMatch(x));
      if (c.notes) c.notes = replaceHashtagInText(c.notes, name, "");
    });
    (proj.notes || []).forEach(n => {
      if (Array.isArray(n.tags)) n.tags = n.tags.filter(x => !isMatch(x));
      if (n.content) n.content = replaceHashtagInText(n.content, name, "");
      if (n.body) n.body = replaceHashtagInText(n.body, name, "");
    });
    (proj.files || []).forEach(f => {
      if (Array.isArray(f.tags)) f.tags = f.tags.filter(x => !isMatch(x));
      if (f.notes) f.notes = replaceHashtagInText(f.notes, name, "");
    });
    (proj.calendar || []).forEach(ev => {
      if (Array.isArray(ev.tags)) ev.tags = ev.tags.filter(x => !isMatch(x));
      if (ev.notes) ev.notes = replaceHashtagInText(ev.notes, name, "");
    });
    getAllBoardNodes(proj).forEach(nd => {
      if (Array.isArray(nd.tags)) nd.tags = nd.tags.filter(x => !isMatch(x));
      if (nd.text) nd.text = replaceHashtagInText(nd.text, name, "");
      if (nd.html) nd.html = replaceHashtagInText(nd.html, name, "");
    });
  }
}

function deleteTagsGlobally(proj, items) {
  if (!proj || !items?.length) return;
  store.pushUndoSnapshot(`Excluir ${items.length} tag(s)`);
  for (const it of items) {
    store.moveToTrash("tag", { type: it.type || "tag", name: it.name, color: it.color || "" }, it.name);
    removeSingleTagFromProject(proj, it.type, it.name);
    selectedTagKeys.delete(it.key);
    try { closeFloatingWindow?.(encodeWinId(it.key)); } catch (_) {}
  }
  store.save(true);
}

function makeUniqueCopyName(existingLowerSet, baseName) {
  let candidate = `${baseName}-copia`;
  let n = 2;
  while (existingLowerSet.has(candidate.toLowerCase())) {
    candidate = `${baseName}-copia-${n}`;
    n++;
  }
  existingLowerSet.add(candidate.toLowerCase());
  return candidate;
}

function duplicateTags(proj, items) {
  if (!proj || !items?.length) return 0;
  proj.customTags = Array.isArray(proj.customTags) ? proj.customTags : [];
  const existingAll = collectAllTags(proj);
  const byTypeNames = {
    tag: new Set(existingAll.filter(x => x.type === "tag").map(x => x.name.toLowerCase())),
    phase: new Set(existingAll.filter(x => x.type === "phase").map(x => x.name.toLowerCase())),
    owner: new Set(existingAll.filter(x => x.type === "owner").map(x => x.name.toLowerCase()))
  };

  let created = 0;
  for (const it of items) {
    const type = it.type || "tag";
    const nameSet = byTypeNames[type] || byTypeNames.tag;
    const copyName = makeUniqueCopyName(nameSet, it.name);
    const color = sanitizeHexColor(it.color, deterministicColor(type, copyName));
    proj.customTags.push({ type, name: copyName, color });
    created++;
  }
  store.save(true);
  return created;
}

function navigateToRecord(ref, tagItem) {
  if (!ref) return;
  const mod = ref.moduleId;
  const opts = {};
  if (mod === "tasks" && tagItem?.type === "owner") {
    opts.ownerFilter = tagItem.name;
  }

  if (typeof window.navigateTo === "function") {
    window.navigateTo(mod, ref.collabId || null, opts);
  } else {
    store.state.activeModule = mod;
    store.save(false);
  }

  // Post-navigation smart landing so the user lands directly on the exact record
  setTimeout(() => {
    const ping = (el) => {
      if (!el) return false;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("collab-ping");
      setTimeout(() => el.classList.remove("collab-ping"), 1600);
      return true;
    };

    if (mod === "notes" && ref.itemId) {
      const noteRow = document.querySelector(`[data-nid="${CSS.escape(ref.itemId)}"]`);
      if (noteRow) {
        noteRow.click();
        ping(noteRow);
        return;
      }
    }

    if (mod === "team" && ref.itemId) {
      const boardBtn = document.getElementById("tsBoard");
      if (boardBtn && !boardBtn.classList.contains("active")) {
        boardBtn.click();
      }
      setTimeout(() => {
        const sticky = document.querySelector(`[data-snid="${CSS.escape(ref.itemId)}"]`)
          || document.querySelector(`[data-collab-id="${CSS.escape(ref.collabId || "")}"]`);
        ping(sticky);
      }, 90);
      return;
    }

    if (mod === "tasks" && ref.itemId) {
      const el = document.querySelector(`[data-collab-id="task-${CSS.escape(ref.itemId)}"]`)
        || document.querySelector(`[data-collab-id="kcard-${CSS.escape(ref.itemId)}"]`)
        || document.querySelector(`[data-tid="${CSS.escape(ref.itemId)}"]`);
      if (ping(el)) return;
    }

    if (ref.collabId) {
      const el = document.querySelector(`[data-collab-id="${CSS.escape(ref.collabId)}"]`);
      ping(el);
    }
  }, 110);
}

/**
 * Opens an interactive floating detail window (via window-manager.js) listing every record
 * across ALL project modules that uses this tag, with live search, module filter chips,
 * color customization, and direct click-to-navigate on every record.
 */
export function openTagDetailWindow(tagKeyOrObj, ui) {
  const proj = store.getActiveProject();
  if (!proj) return;

  const key = typeof tagKeyOrObj === "string" ? tagKeyOrObj : tagKeyOrObj?.key;
  const all = collectAllTags(proj);
  const initialItem = all.find(x => x.key === key) || (typeof tagKeyOrObj === "object" ? tagKeyOrObj : null);
  if (!initialItem) return;

  const winId = encodeWinId(initialItem.key);
  const meta = TYPE_META[initialItem.type] || TYPE_META.tag;

  let detailSearch = "";
  let detailMod = "all";

  const mountDetailBody = (bodyEl) => {
    const renderBody = () => {
      const activeProj = store.getActiveProject();
      if (!activeProj) {
        bodyEl.innerHTML = `<div style="padding:18px;color:var(--muted);">Nenhum projeto ativo.</div>`;
        return;
      }
      const fresh = collectAllTags(activeProj).find(x => x.key === initialItem.key) || {
        ...initialItem,
        refs: [],
        count: 0
      };
      const fMeta = TYPE_META[fresh.type] || TYPE_META.tag;
      const refs = fresh.refs || [];

      const countsByMod = { all: refs.length };
      for (const m of MODULE_DEFS) {
        if (m.id !== "all") countsByMod[m.id] = 0;
      }
      refs.forEach(r => {
        if (countsByMod[r.moduleId] !== undefined) countsByMod[r.moduleId]++;
      });

      const q = detailSearch.trim().toLowerCase();
      const filtered = refs.filter(r => {
        if (detailMod !== "all" && r.moduleId !== detailMod) return false;
        if (q) {
          const hay = `${r.title || ""} ${r.subtitle || ""} ${r.module || ""} ${r.itemId || ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      bodyEl.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:12px;height:100%;min-width:0;">
          <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-radius:10px;border:1px solid ${esc(fresh.color)}44;background:${esc(fresh.color)}12;">
            <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1 1 200px;">
              <label title="Alterar cor da tag" style="display:inline-flex;align-items:center;cursor:pointer;position:relative;flex-shrink:0;">
                <span style="width:20px;height:20px;border-radius:6px;background:${esc(fresh.color)};border:2px solid rgba(255,255,255,0.28);display:inline-block;box-shadow:0 0 10px ${esc(fresh.color)}66;"></span>
                <input type="color" id="tdColorInp" value="${esc(fresh.color)}" style="position:absolute;inset:0;opacity:0;cursor:pointer;width:20px;height:20px;padding:0;border:0;">
              </label>
              <div style="min-width:0;">
                <div style="font-weight:700;font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${fresh.type === "tag" ? "#" : ""}${esc(fresh.name)}</div>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px;">
                  <span class="chip ${fMeta.cls}" style="font-size:10.5px;">${fMeta.label}</span>
                  <span class="mono" style="font-size:11.5px;color:var(--muted);">${refs.length} registro(s) no projeto</span>
                </div>
              </div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm" id="tdRenameBtn" title="Renomear globalmente">${svgIcon("edit", 12)} Renomear</button>
              <button type="button" class="btn btn-sm" id="tdDupBtn" title="Duplicar tag">${svgIcon("duplicate", 12)} Duplicar</button>
              <button type="button" class="btn btn-sm btn-danger" id="tdDelBtn" title="Excluir tag">${svgIcon("trash", 12)}</button>
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;min-width:0;">
            <input type="text" id="tdSearchInp" value="${esc(detailSearch)}" placeholder="Filtrar registros por título, ID, categoria ou módulo..." style="width:100%;">
            <div style="display:flex;flex-wrap:wrap;gap:6px;" id="tdModChips">
              ${MODULE_DEFS.map(m => {
                const cnt = countsByMod[m.id] || 0;
                const active = detailMod === m.id;
                const dimmed = m.id !== "all" && cnt === 0 && !active;
                return `
                  <button type="button" class="chip ${active ? "chip-cyan" : ""}" data-td-mod="${m.id}"
                    style="cursor:pointer;font-size:11px;padding:4px 9px;${dimmed ? "opacity:0.45;" : ""}${active ? "font-weight:700;" : ""}">
                    ${m.icon} ${esc(m.label)} <span class="mono" style="margin-left:3px;opacity:0.85;">${cnt}</span>
                  </button>
                `;
              }).join("")}
            </div>
          </div>

          <div style="flex:1;overflow-y:auto;display:flex;flex-direction:column;gap:7px;padding-right:2px;min-height:140px;" id="tdRefList">
            ${filtered.length ? filtered.map((r, idx) => {
              const isFin = r.moduleId === "finance" && typeof r.amount === "number" && !Number.isNaN(r.amount);
              const amtCls = r.amount >= 0 ? "c-pos" : "c-neg";
              return `
                <button type="button" data-td-open="${idx}"
                  style="display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;text-align:left;padding:10px 12px;border-radius:9px;border:1px solid var(--border);background:var(--glass);color:var(--text);cursor:pointer;transition:border-color 0.15s,background 0.15s;">
                  <div style="display:flex;align-items:flex-start;gap:9px;min-width:0;flex:1;">
                    <span style="font-size:15px;line-height:1.2;flex-shrink:0;">${r.icon || "•"}</span>
                    <div style="min-width:0;flex:1;">
                      <div style="font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.title)}</div>
                      <div style="font-size:11.5px;color:var(--muted);display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px;">
                        <span class="chip" style="font-size:10px;padding:1px 6px;">${esc(r.module)}</span>
                        ${r.subtitle ? `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.subtitle)}</span>` : ""}
                      </div>
                    </div>
                  </div>
                  <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                    ${isFin ? `<span class="mono ${amtCls}" style="font-size:12px;font-weight:700;">${esc(fmtBRL(r.amount))}</span>` : ""}
                    <span class="chip chip-cyan" style="font-size:10.5px;">Abrir ↗</span>
                  </div>
                </button>
              `;
            }).join("") : `
              <div style="padding:28px 16px;text-align:center;color:var(--muted);border:1px dashed var(--border);border-radius:10px;">
                ${refs.length === 0
                  ? "Esta tag está cadastrada mas ainda não possui vínculos em nenhum módulo."
                  : "Nenhum registro encontrado com este filtro."}
              </div>
            `}
          </div>
        </div>
      `;

      const colorInp = bodyEl.querySelector("#tdColorInp");
      if (colorInp) {
        colorInp.onchange = () => {
          setTagColor(activeProj, fresh.type, fresh.name, colorInp.value);
          renderBody();
          ui?.toast?.(`Cor de "${fresh.name}" atualizada!`);
        };
      }

      const searchInp = bodyEl.querySelector("#tdSearchInp");
      if (searchInp) {
        searchInp.oninput = (e) => {
          const caret = e.target.selectionStart;
          detailSearch = e.target.value;
          renderBody();
          const nextInp = bodyEl.querySelector("#tdSearchInp");
          if (nextInp) {
            nextInp.focus();
            try { nextInp.setSelectionRange(caret, caret); } catch (_) {}
          }
        };
      }

      bodyEl.querySelectorAll("[data-td-mod]").forEach(btn => {
        btn.onclick = () => {
          detailMod = btn.dataset.tdMod;
          renderBody();
        };
      });

      bodyEl.querySelectorAll("[data-td-open]").forEach(btn => {
        btn.onclick = () => {
          const ref = filtered[Number(btn.dataset.tdOpen)];
          if (!ref) return;
          navigateToRecord(ref, fresh);
          ui?.toast?.(`Abrindo em ${ref.module}: ${ref.title}`);
        };
      });

      const renameBtn = bodyEl.querySelector("#tdRenameBtn");
      if (renameBtn) {
        renameBtn.onclick = () => {
          ui?.promptModal?.("Renomear Tag Globalmente", `Novo nome para "${fresh.name}" (atualiza em todas as abas)`, fresh.name, (newName) => {
            if (renameTagGlobally(activeProj, fresh.type, fresh.name, newName)) {
              initialItem.name = newName.trim();
              initialItem.key = `${fresh.type}::${initialItem.name}`;
              ui.toast(`"${fresh.name}" renomeada para "${initialItem.name}"!`);
              renderBody();
            }
          });
        };
      }

      const dupBtn = bodyEl.querySelector("#tdDupBtn");
      if (dupBtn) {
        dupBtn.onclick = () => {
          duplicateTags(activeProj, [fresh]);
          ui?.toast?.(`Cópia de "${fresh.name}" criada!`);
        };
      }

      const delBtn = bodyEl.querySelector("#tdDelBtn");
      if (delBtn) {
        delBtn.onclick = () => {
          ui?.confirmModal?.("Excluir Tag Globalmente?", `Remover "${fresh.name}" do projeto e limpar seus ${refs.length} vínculo(s) em todos os módulos?`, () => {
            deleteTagsGlobally(activeProj, [fresh]);
            ui?.closeModal?.();
            ui?.toast?.(`Tag "${fresh.name}" excluída.`);
          });
        };
      }
    };

    renderBody();
  };

  if (typeof openFloatingWindow === "function") {
    openFloatingWindow({
      id: winId,
      kind: "tag-detail",
      title: `${initialItem.type === "tag" ? "#" : ""}${initialItem.name}`,
      subtitle: `${meta.label} • ${initialItem.count} uso(s)`,
      icon: "tags",
      accent: initialItem.color,
      width: 600,
      height: 520,
      minWidth: 360,
      minHeight: 340,
      renderBody: mountDetailBody,
      onClose: () => {}
    });
  } else if (ui?.openModal) {
    ui.openModal(`🏷 ${initialItem.name}`, `<div id="tdFallbackRoot"></div>`, (body) => {
      const target = body.querySelector("#tdFallbackRoot") || body;
      mountDetailBody(target);
    });
  }
}

export function openNewTagModal(ui) {
  const proj = store.getActiveProject();
  if (!proj) return;
  let chosenColor = TAG_COLOR_PALETTE[0];

  ui.openModal("Nova Tag / Fase / Responsável", `
    <div class="field"><label>Tipo</label>
      <select id="ntType">
        <option value="tag">Tag Geral (Todos os módulos)</option>
        <option value="phase">Fase de Produção</option>
        <option value="owner">Responsável</option>
      </select>
    </div>
    <div class="field"><label>Nome</label><input type="text" id="ntName" placeholder="Ex: Pós-Produção / Palco Principal"></div>
    <div class="field">
      <label>Cor da Tag</label>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <input type="color" id="ntColor" value="${chosenColor}" style="width:44px;height:34px;padding:2px;cursor:pointer;">
        <div style="display:flex;gap:6px;flex-wrap:wrap;" id="ntSwatches">
          ${TAG_COLOR_PALETTE.map(c => `
            <button type="button" data-nt-swatch="${c}" title="${c}"
              style="width:22px;height:22px;border-radius:6px;background:${c};border:2px solid ${c === chosenColor ? "#fff" : "transparent"};cursor:pointer;"></button>
          `).join("")}
        </div>
      </div>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
      <button type="button" class="btn btn-ghost" id="ntCancel">Cancelar</button>
      <button type="button" class="btn btn-neon" id="ntSave">Cadastrar</button>
    </div>
  `, (body) => {
    const colorInp = body.querySelector("#ntColor");
    const syncSwatches = (hex) => {
      chosenColor = sanitizeHexColor(hex, TAG_COLOR_PALETTE[0]);
      colorInp.value = chosenColor;
      body.querySelectorAll("[data-nt-swatch]").forEach(btn => {
        btn.style.borderColor = btn.dataset.ntSwatch.toLowerCase() === chosenColor ? "#fff" : "transparent";
      });
    };
    colorInp.oninput = () => syncSwatches(colorInp.value);
    body.querySelectorAll("[data-nt-swatch]").forEach(btn => {
      btn.onclick = () => syncSwatches(btn.dataset.ntSwatch);
    });
    body.querySelector("#ntCancel").onclick = () => ui.closeModal();
    body.querySelector("#ntSave").onclick = () => {
      const name = body.querySelector("#ntName").value.trim();
      const type = body.querySelector("#ntType").value;
      if (!name) return ui.toast("Informe o nome da tag.");
      proj.customTags = proj.customTags || [];
      const existing = proj.customTags.find(c => (c.type || "tag") === type && String(c.name || "").toLowerCase() === name.toLowerCase());
      if (existing) {
        existing.color = chosenColor;
      } else {
        proj.customTags.push({ type, name, color: chosenColor });
      }
      store.save(true);
      ui.closeModal();
      ui.toast("Tag cadastrada!");
    };
  });
}

function renderModuleSummaryPills(refs) {
  if (!refs.length) return `<span style="color:var(--muted);font-size:11.5px;">Sem vínculos</span>`;
  const counts = new Map();
  refs.forEach(r => counts.set(r.moduleId, (counts.get(r.moduleId) || 0) + 1));
  return Array.from(counts.entries()).map(([modId, cnt]) => {
    const m = MODULE_META[modId] || { icon: "•", label: modId };
    return `<span class="chip" style="font-size:10px;padding:1px 6px;">${m.icon} ${esc(m.label)}: ${cnt}</span>`;
  }).join("");
}

export function renderTags(root, ui) {
  const proj = store.getActiveProject();
  if (!proj) return;
  const all = collectAllTags(proj);

  // Prune stale selection keys
  const validKeys = new Set(all.map(x => x.key));
  for (const k of Array.from(selectedTagKeys)) {
    if (!validKeys.has(k)) selectedTagKeys.delete(k);
  }

  const totalRefs = all.reduce((sum, x) => sum + x.count, 0);

  root.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi"><div class="kpi-label">Total de Tags</div><div class="kpi-val">${all.length}</div><div class="kpi-sub">${totalRefs} vínculo(s) no projeto</div></div>
      <div class="kpi"><div class="kpi-label">Fases</div><div class="kpi-val c-blue">${all.filter(x => x.type === "phase").length}</div><div class="kpi-sub">Etapas cadastradas</div></div>
      <div class="kpi"><div class="kpi-label">Responsáveis</div><div class="kpi-val c-cyan">${all.filter(x => x.type === "owner").length}</div><div class="kpi-sub">Membros/áreas atribuídas</div></div>
      <div class="kpi"><div class="kpi-label">Tags Gerais</div><div class="kpi-val c-purple">${all.filter(x => x.type === "tag").length}</div><div class="kpi-sub">Cruzando todos os módulos</div></div>
    </div>

    <div class="toolbar" style="flex-wrap:wrap;gap:10px;">
      <div class="toolbar-group" style="flex:1 1 280px;flex-wrap:wrap;min-width:0;">
        <input type="text" id="tgSearch" value="${esc(tgSearch)}" placeholder="Buscar tag, fase ou responsável..." style="flex:1 1 190px;max-width:280px;min-width:140px;">
        <select id="tgType" style="width:170px;max-width:100%;">
          <option value="">Todos os Tipos</option>
          <option value="tag" ${tgType === "tag" ? "selected" : ""}>Tags Gerais</option>
          <option value="phase" ${tgType === "phase" ? "selected" : ""}>Fases</option>
          <option value="owner" ${tgType === "owner" ? "selected" : ""}>Responsáveis</option>
        </select>
        <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:var(--muted);cursor:pointer;padding:5px 9px;border-radius:8px;border:1px solid var(--border);background:var(--glass);user-select:none;">
          <input type="checkbox" id="tgSelectAll" style="cursor:pointer;">
          <span>Selecionar todas</span>
        </label>
      </div>

      <div class="toolbar-group" style="flex-wrap:wrap;">
        <div class="segmented view-toggle-bar" role="group" aria-label="Modo de visualização">
          <button type="button" class="seg-btn ${tgView === "cards" ? "active" : ""}" data-tview="cards" title="Visualização em Cards">${svgIcon("grid", 13)} Cards</button>
          <button type="button" class="seg-btn ${tgView === "list" ? "active" : ""}" data-tview="list" title="Visualização em Lista">${svgIcon("list", 13)} Lista</button>
          <button type="button" class="seg-btn ${tgView === "table" ? "active" : ""}" data-tview="table" title="Visualização em Tabela">${svgIcon("table", 13)} Tabela</button>
        </div>
      </div>
    </div>

    <div id="tagsBulkBar"></div>
    <div id="tagsContainer"></div>
  `;

  const getFiltered = () => all.filter(item => {
    if (tgType && item.type !== tgType) return false;
    if (tgSearch && !item.name.toLowerCase().includes(tgSearch.toLowerCase())) return false;
    return true;
  });

  const renderBulkBar = (visibleList) => {
    const bulkHost = root.querySelector("#tagsBulkBar");
    const selectAllChk = root.querySelector("#tgSelectAll");
    const visibleKeys = visibleList.map(x => x.key);
    const allVisibleSelected = visibleKeys.length > 0 && visibleKeys.every(k => selectedTagKeys.has(k));
    const someVisibleSelected = visibleKeys.some(k => selectedTagKeys.has(k));

    if (selectAllChk) {
      selectAllChk.checked = allVisibleSelected;
      selectAllChk.indeterminate = !allVisibleSelected && someVisibleSelected;
    }

    const selCount = selectedTagKeys.size;
    if (!selCount) {
      bulkHost.innerHTML = "";
      return;
    }

    bulkHost.innerHTML = `
      <div class="batch-bar" style="position:sticky;top:8px;z-index:12;backdrop-filter:blur(10px);">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong>${svgIcon("tags", 14)} ${selCount} tag(s) selecionada(s)</strong>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${selCount >= 2 ? `<button type="button" class="btn btn-sm btn-neon" id="tgBulkMerge">${svgIcon("link", 13)} Mesclar Selecionadas</button>` : ""}
          <button type="button" class="btn btn-sm" id="tgBulkDup">${svgIcon("duplicate", 13)} Duplicar Selecionadas</button>
          <button type="button" class="btn btn-sm btn-danger" id="tgBulkDel">${svgIcon("trash", 13)} Excluir Selecionadas</button>
          <button type="button" class="btn btn-sm btn-ghost" id="tgBulkClear">${svgIcon("close", 13)} Limpar</button>
        </div>
      </div>
    `;

    const mergeBtn = bulkHost.querySelector("#tgBulkMerge");
    if (mergeBtn) {
      mergeBtn.onclick = () => {
        const items = all.filter(x => selectedTagKeys.has(x.key));
        if (items.length < 2) return;
        ui.openModal("Mesclar Tags Selecionadas", `
          <div class="info-banner" style="font-size:12px;margin-bottom:10px;">
            Todas as referências das <strong>${items.length}</strong> tags selecionadas (Tarefas, CRM, Notas, Finanças, Arquivos, Calendário e Mural) serão migradas para a tag destino.
          </div>
          <div class="field">
            <label>Tag Destino (escolha ou digite uma nova)</label>
            <input type="text" id="tgMergeTarget" list="tgMergeList" value="${esc(items[0].name)}" placeholder="Nome da tag destino">
            <datalist id="tgMergeList">
              ${items.map(it => `<option value="${esc(it.name)}">`).join("")}
            </datalist>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
            <button type="button" class="btn btn-ghost" id="tgMergeCancel">Cancelar</button>
            <button type="button" class="btn btn-neon" id="tgMergeOk">${svgIcon("check", 13)} Mesclar Agora</button>
          </div>
        `, (mBody) => {
          mBody.querySelector("#tgMergeCancel").onclick = () => ui.closeModal();
          mBody.querySelector("#tgMergeOk").onclick = () => {
            const targetName = mBody.querySelector("#tgMergeTarget").value.trim();
            if (!targetName) return ui.toast("Informe o nome da tag destino.");
            store.pushUndoSnapshot(`Mesclar ${items.length} tags em ${targetName}`);
            for (const it of items) {
              if (it.name.toLowerCase() !== targetName.toLowerCase()) {
                renameTagGlobally(proj, it.type, it.name, targetName);
              }
            }
            selectedTagKeys.clear();
            ui.closeModal();
            ui.toast(`${items.length} tags mescladas em "${targetName}"!`);
          };
        });
      };
    }

    bulkHost.querySelector("#tgBulkDup").onclick = () => {
      const items = all.filter(x => selectedTagKeys.has(x.key));
      if (!items.length) return;
      const n = duplicateTags(proj, items);
      selectedTagKeys.clear();
      ui.toast(`${n} tag(s) duplicada(s)!`);
    };

    bulkHost.querySelector("#tgBulkDel").onclick = () => {
      const items = all.filter(x => selectedTagKeys.has(x.key));
      if (!items.length) return;
      const totalLinks = items.reduce((s, x) => s + x.count, 0);
      ui.confirmModal(
        `Excluir ${items.length} Tag(s) Selecionada(s)?`,
        `Remover ${items.length} tag(s) do projeto e limpar ${totalLinks} vínculo(s) em tarefas, contatos, notas, arquivos, calendário, finanças e mural?`,
        () => {
          deleteTagsGlobally(proj, items);
          selectedTagKeys.clear();
          ui.toast(`${items.length} tag(s) excluída(s) com sucesso.`);
        }
      );
    };

    bulkHost.querySelector("#tgBulkClear").onclick = () => {
      selectedTagKeys.clear();
      renderContent();
    };
  };

  const renderContent = () => {
    const list = getFiltered();
    renderBulkBar(list);

    const host = root.querySelector("#tagsContainer");
    if (!list.length) {
      host.innerHTML = `<div class="card" style="color:var(--muted);text-align:center;padding:28px;">Nenhuma tag encontrada.</div>`;
      return;
    }

    if (tgView === "cards") {
      host.innerHTML = `
        <div class="tags-card-grid" id="tagsGrid">
          ${list.map(item => {
            const meta = TYPE_META[item.type] || TYPE_META.tag;
            const isSel = selectedTagKeys.has(item.key);
            return `
              <div class="card card-3d tag-grid-card" data-collab-id="tagcard-${esc(item.key)}" data-topen="${esc(item.key)}"
                style="cursor:pointer;position:relative;border-color:${isSel ? "var(--neon-cyan)" : `${esc(item.color)}40`};${isSel ? "box-shadow:0 0 0 1px var(--neon-cyan), 0 8px 24px rgba(0,240,181,0.12);" : ""}">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
                  <div style="display:flex;align-items:center;gap:6px;min-width:0;">
                    <input type="checkbox" data-tchk="${esc(item.key)}" ${isSel ? "checked" : ""} title="Selecionar tag" style="cursor:pointer;flex-shrink:0;">
                    <span style="width:10px;height:10px;border-radius:50%;background:${esc(item.color)};box-shadow:0 0 8px ${esc(item.color)}88;flex-shrink:0;" title="Cor: ${esc(item.color)}"></span>
                    <span class="chip ${meta.cls}">${meta.label}</span>
                  </div>
                  <span class="mono" style="font-size:11px;color:var(--muted);flex-shrink:0;">${item.count} uso(s)</span>
                </div>

                <strong style="display:block;font-size:14px;margin-bottom:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                  ${item.type === "tag" ? "#" : ""}${esc(item.name)}
                </strong>

                <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px;">
                  ${renderModuleSummaryPills(item.refs)}
                </div>

                <div style="font-size:11px;color:var(--muted);margin-bottom:10px;max-height:42px;overflow:hidden;flex:1;">
                  ${item.refs.length
                    ? item.refs.slice(0, 2).map(r => `<div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">• <strong>${esc(r.module)}:</strong> ${esc(r.label)}</div>`).join("")
                    : "Sem vínculos ainda"}
                </div>

                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:auto;padding-top:8px;border-top:1px solid var(--border);">
                  <button type="button" class="btn btn-sm btn-neon" data-tdetail="${esc(item.key)}" title="Ver registros vinculados">${svgIcon("search", 12)} Detalhes</button>
                  <div style="display:flex;gap:4px;">
                    <button type="button" class="icon-btn" style="width:28px;height:28px;" data-tedit="${esc(item.key)}" title="Renomear globalmente">${svgIcon("edit", 12)}</button>
                    <button type="button" class="icon-btn" style="width:28px;height:28px;" data-tdup="${esc(item.key)}" title="Duplicar tag">${svgIcon("duplicate", 12)}</button>
                    <button type="button" class="icon-btn" style="width:28px;height:28px;color:var(--danger);" data-tdel="${esc(item.key)}" title="Excluir tag">${svgIcon("trash", 12)}</button>
                  </div>
                </div>
              </div>
            `;
          }).join("")}
        </div>
      `;
    } else if (tgView === "list") {
      host.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:8px;" id="tagsList">
          ${list.map(item => {
            const meta = TYPE_META[item.type] || TYPE_META.tag;
            const isSel = selectedTagKeys.has(item.key);
            return `
              <div class="card" data-collab-id="tagcard-${esc(item.key)}" data-topen="${esc(item.key)}"
                style="padding:11px 14px;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;border-color:${isSel ? "var(--neon-cyan)" : "var(--border)"};">
                <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1 1 220px;">
                  <input type="checkbox" data-tchk="${esc(item.key)}" ${isSel ? "checked" : ""} title="Selecionar tag" style="cursor:pointer;flex-shrink:0;">
                  <span style="width:14px;height:14px;border-radius:4px;background:${esc(item.color)};box-shadow:0 0 8px ${esc(item.color)}77;flex-shrink:0;"></span>
                  <div style="min-width:0;flex:1;">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <strong style="font-size:14px;">${item.type === "tag" ? "#" : ""}${esc(item.name)}</strong>
                      <span class="chip ${meta.cls}" style="font-size:10.5px;">${meta.label}</span>
                      <span class="mono" style="font-size:11.5px;color:var(--muted);">${item.count} uso(s)</span>
                    </div>
                    <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;">
                      ${renderModuleSummaryPills(item.refs)}
                    </div>
                  </div>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;flex-shrink:0;">
                  <button type="button" class="btn btn-sm btn-neon" data-tdetail="${esc(item.key)}">${svgIcon("search", 12)} Detalhes</button>
                  <button type="button" class="btn btn-sm" data-tedit="${esc(item.key)}" title="Renomear">${svgIcon("edit", 12)}</button>
                  <button type="button" class="btn btn-sm" data-tdup="${esc(item.key)}" title="Duplicar">${svgIcon("duplicate", 12)}</button>
                  <button type="button" class="btn btn-sm btn-danger" data-tdel="${esc(item.key)}" title="Excluir">${svgIcon("trash", 12)}</button>
                </div>
              </div>
            `;
          }).join("")}
        </div>
      `;
    } else {
      const allVisSel = list.length > 0 && list.every(x => selectedTagKeys.has(x.key));
      host.innerHTML = `
        <div class="table-wrap table-scroll-wrap">
          <table id="tagsTable">
            <thead>
              <tr>
                <th style="width:38px;text-align:center;">
                  <input type="checkbox" id="tgTableSelectAll" ${allVisSel ? "checked" : ""} title="Selecionar todas visíveis" style="cursor:pointer;">
                </th>
                <th>Tag</th>
                <th>Tipo</th>
                <th>Usos</th>
                <th>Módulos Vinculados</th>
                <th style="text-align:right;">Ações</th>
              </tr>
            </thead>
            <tbody>
              ${list.map(item => {
                const meta = TYPE_META[item.type] || TYPE_META.tag;
                const isSel = selectedTagKeys.has(item.key);
                return `
                  <tr data-collab-id="tagcard-${esc(item.key)}" data-topen="${esc(item.key)}"
                    style="cursor:pointer;${isSel ? "background:rgba(0,240,181,0.08);" : ""}">
                    <td style="text-align:center;">
                      <input type="checkbox" data-tchk="${esc(item.key)}" ${isSel ? "checked" : ""} style="cursor:pointer;">
                    </td>
                    <td>
                      <div style="display:flex;align-items:center;gap:8px;">
                        <span style="width:12px;height:12px;border-radius:4px;background:${esc(item.color)};display:inline-block;flex-shrink:0;"></span>
                        <strong>${item.type === "tag" ? "#" : ""}${esc(item.name)}</strong>
                      </div>
                    </td>
                    <td><span class="chip ${meta.cls}">${meta.label}</span></td>
                    <td class="mono" style="font-weight:700;">${item.count}</td>
                    <td>
                      <div style="display:flex;flex-wrap:wrap;gap:4px;">
                        ${renderModuleSummaryPills(item.refs)}
                      </div>
                    </td>
                    <td style="text-align:right;white-space:nowrap;">
                      <button type="button" class="btn btn-sm btn-neon" data-tdetail="${esc(item.key)}" title="Ver detalhes">${svgIcon("search", 12)}</button>
                      <button type="button" class="btn btn-sm" data-tedit="${esc(item.key)}" title="Renomear">${svgIcon("edit", 12)}</button>
                      <button type="button" class="btn btn-sm" data-tdup="${esc(item.key)}" title="Duplicar">${svgIcon("duplicate", 12)}</button>
                      <button type="button" class="btn btn-sm btn-danger" data-tdel="${esc(item.key)}" title="Excluir">${svgIcon("trash", 12)}</button>
                    </td>
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table>
        </div>
      `;

      const tblAll = host.querySelector("#tgTableSelectAll");
      if (tblAll) {
        tblAll.onchange = () => {
          if (tblAll.checked) list.forEach(x => selectedTagKeys.add(x.key));
          else list.forEach(x => selectedTagKeys.delete(x.key));
          renderContent();
        };
      }
    }

    // Bind checkboxes (stopPropagation so selecting does NOT open detail window)
    host.querySelectorAll("[data-tchk]").forEach(chk => {
      chk.onclick = (e) => e.stopPropagation();
      chk.onchange = () => {
        const key = chk.dataset.tchk;
        if (chk.checked) selectedTagKeys.add(key);
        else selectedTagKeys.delete(key);
        renderContent();
      };
    });

    // Bind clicking card / row to open detail window
    host.querySelectorAll("[data-topen]").forEach(el => {
      el.onclick = (e) => {
        if (e.target.closest("button, input, a, select, label")) return;
        openTagDetailWindow(el.dataset.topen, ui);
      };
    });

    // Bind explicit detail button
    host.querySelectorAll("[data-tdetail]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        openTagDetailWindow(btn.dataset.tdetail, ui);
      };
    });

    // Bind rename
    host.querySelectorAll("[data-tedit]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const { type, name } = parseTagKey(btn.dataset.tedit);
        ui.promptModal("Renomear Tag Globalmente", `Novo nome para "${name}" (atualiza em todas as abas)`, name, (newName) => {
          if (renameTagGlobally(proj, type, name, newName)) {
            ui.toast(`"${name}" renomeada para "${newName}"!`);
          }
        });
      };
    });

    // Bind single duplicate
    host.querySelectorAll("[data-tdup]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const item = all.find(x => x.key === btn.dataset.tdup);
        if (!item) return;
        duplicateTags(proj, [item]);
        ui.toast(`Tag "${item.name}" duplicada!`);
      };
    });

    // Bind single delete
    host.querySelectorAll("[data-tdel]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const item = all.find(x => x.key === btn.dataset.tdel);
        if (!item) return;
        ui.confirmModal(
          "Excluir Tag Globalmente?",
          `Remover "${item.name}" do projeto e limpar ${item.count} vínculo(s) em todos os módulos?`,
          () => {
            deleteTagsGlobally(proj, [item]);
            ui.toast(`Tag "${item.name}" excluída.`);
          }
        );
      };
    });
  };

  root.querySelector("#tgSearch").oninput = (e) => {
    tgSearch = e.target.value;
    renderContent();
  };

  root.querySelector("#tgType").onchange = (e) => {
    tgType = e.target.value;
    renderContent();
  };

  root.querySelector("#tgSelectAll").onchange = (e) => {
    const visible = getFiltered();
    if (e.target.checked) visible.forEach(x => selectedTagKeys.add(x.key));
    else visible.forEach(x => selectedTagKeys.delete(x.key));
    renderContent();
  };

  root.querySelectorAll("[data-tview]").forEach(btn => {
    btn.onclick = () => {
      tgView = btn.dataset.tview;
      root.querySelectorAll("[data-tview]").forEach(b => b.classList.toggle("active", b.dataset.tview === tgView));
      renderContent();
    };
  });

  renderContent();
}
