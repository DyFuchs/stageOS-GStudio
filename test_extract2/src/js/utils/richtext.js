/**
 * STAGE//OS Rich Text Editor & Sanitized Renderer
 * Offline-first contenteditable with compact inline toolbar, SVG icons,
 * full categorized emoji picker, interactive strikethrough checklists,
 * '@' mention autocomplete, and '/' rich-template autocomplete.
 */
import { store, DEFAULT_RICH_TEMPLATES } from "../store.js";
import { esc } from "./helpers.js";
import { svgIcon } from "./icons.js";
import { openFullEmojiPicker, closeFullEmojiPicker } from "./emoji-catalog.js";
import {
  collectMentionEntities,
  formatMentionHtml,
  renderMentionLinks,
  showMentionPopover
} from "../mentions.js";

export { formatMentionHtml };

const RT_FONTS = [
  { label: "Fonte padrão", value: "" },
  { label: "Inter", value: "Inter, system-ui, sans-serif" },
  { label: "Space Grotesk", value: "Space Grotesk, sans-serif" },
  { label: "JetBrains Mono", value: "JetBrains Mono, monospace" },
  { label: "Georgia (Serif)", value: "Georgia, serif" },
  { label: "Arial", value: "Arial, sans-serif" },
  { label: "Courier New", value: "Courier New, monospace" }
];

const ALLOWED_RT_TAGS = [
  "div", "p", "br", "span", "strong", "b", "em", "i", "u", "s", "strike", "del",
  "ul", "ol", "li", "blockquote", "code", "pre", "hr",
  "h1", "h2", "h3", "h4", "a", "font", "input", "label", "img"
];

const ALLOWED_RT_ATTRS = [
  "class", "style", "href", "target", "rel", "title", "face", "color", "align",
  "type", "checked", "contenteditable", "src", "alt",
  "data-mention-type", "data-mention-id", "data-mention-label",
  "data-mention-kind", "data-mention-url", "data-mention-insert"
];

let globalCheckDelegationBound = false;

function ensureGlobalChecklistDelegation() {
  if (globalCheckDelegationBound || typeof document === "undefined") return;
  globalCheckDelegationBound = true;

  document.addEventListener("change", (e) => {
    const chk = e.target;
    if (!chk || chk.tagName !== "INPUT" || chk.type !== "checkbox") return;
    const item = chk.closest(".rt-check-item");
    if (!item) return;
    if (chk.checked) {
      chk.setAttribute("checked", "");
      item.classList.add("checked");
    } else {
      chk.removeAttribute("checked");
      item.classList.remove("checked");
    }
    const surface = item.closest(".rt-surface");
    if (surface && typeof surface._rtEmitChange === "function") {
      surface._rtEmitChange();
    }
  });
}

function looksLikeHtml(str) {
  return /<(?:p|div|br|span|strong|b|em|i|u|s|del|strike|ul|ol|li|a|h[1-6]|blockquote|code|pre|font|input)\b/i.test(str);
}

function sanitizeRichHtmlString(html) {
  const raw = String(html || "");
  if (!raw.trim()) return "";

  let clean = raw;
  if (typeof window !== "undefined" && window.DOMPurify) {
    clean = window.DOMPurify.sanitize(raw, {
      ALLOWED_TAGS: ALLOWED_RT_TAGS,
      ALLOWED_ATTR: ALLOWED_RT_ATTRS,
      ALLOW_DATA_ATTR: false,
      KEEP_CONTENT: true
    });
  } else {
    clean = raw
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  }

  if (typeof document === "undefined") return clean;

  const tpl = document.createElement("template");
  tpl.innerHTML = clean;

  tpl.content.querySelectorAll("a").forEach((a) => {
    const href = (a.getAttribute("href") || "").trim();
    if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
    } else if (!href.startsWith("#")) {
      a.removeAttribute("href");
    }
  });

  tpl.content.querySelectorAll("input").forEach((inp) => {
    if (inp.getAttribute("type") !== "checkbox" || !inp.closest(".rt-check-item")) {
      inp.remove();
    }
  });

  tpl.content.querySelectorAll(".rt-check-item").forEach((item) => {
    const cb = item.querySelector('input[type="checkbox"]');
    if (cb) {
      const isChecked = cb.hasAttribute("checked") || item.classList.contains("checked");
      if (isChecked) {
        cb.setAttribute("checked", "");
        item.classList.add("checked");
      } else {
        cb.removeAttribute("checked");
        item.classList.remove("checked");
      }
    }
  });

  tpl.content.querySelectorAll(".rt-mention").forEach((m) => {
    m.setAttribute("contenteditable", "false");
    if (m.textContent && m.textContent.startsWith("@")) {
      m.textContent = m.textContent.slice(1);
    }
  });

  return tpl.innerHTML;
}

/**
 * Safely renders rich HTML (or legacy plain text with newlines / @mentions).
 */
export function renderRichHtml(rawOrHtml) {
  ensureGlobalChecklistDelegation();
  const str = String(rawOrHtml ?? "");
  if (!str.trim()) return "";

  if (!looksLikeHtml(str)) {
    const withMentions = renderMentionLinks(str);
    return withMentions.replace(/\r?\n/g, "<br>");
  }

  return sanitizeRichHtmlString(str);
}

function saveSelectionRange(surface) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!surface.contains(range.commonAncestorContainer)) return null;
  return range.cloneRange();
}

function restoreSelectionRange(surface, range) {
  surface.focus();
  if (!range) return;
  const sel = window.getSelection();
  if (!sel) return;
  sel.removeAllRanges();
  sel.addRange(range);
}

function normalizeChecklistAttributes(surface) {
  surface.querySelectorAll(".rt-check-item").forEach((item) => {
    const cb = item.querySelector('input[type="checkbox"]');
    if (!cb) return;
    if (cb.checked) {
      cb.setAttribute("checked", "");
      item.classList.add("checked");
    } else {
      cb.removeAttribute("checked");
      item.classList.remove("checked");
    }
  });
}

function createCheckItemNode(initialText = "") {
  const div = document.createElement("div");
  div.className = "rt-check-item";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.className = "rt-check-box";
  const span = document.createElement("span");
  span.className = "rt-check-text";
  span.textContent = initialText || "\u200B";
  div.appendChild(cb);
  div.appendChild(span);
  return { div, span, cb };
}

function resolveTemplateVariables(html) {
  const proj = store.getActiveProject();
  const hoje = new Date().toLocaleDateString("pt-BR");
  const map = {
    projeto: esc(proj?.name || "Projeto"),
    data: esc(proj?.date || hoje),
    cidade: esc(proj?.city || ""),
    usuario: esc(store.session?.name || store.state.user?.name || "Produtor(a)"),
    hoje: esc(hoje)
  };
  return String(html || "").replace(/\{\{\s*(projeto|data|cidade|usuario|hoje)\s*\}\}/gi, (_m, k) => map[k.toLowerCase()] ?? "");
}

function getSlashTemplates(query = "") {
  const list = Array.isArray(store.state.richTemplates) && store.state.richTemplates.length
    ? store.state.richTemplates
    : DEFAULT_RICH_TEMPLATES;
  const q = String(query || "").trim().toLowerCase();
  return list.filter(t => {
    if (!q) return true;
    const hay = `${t.slash || ""} ${t.name || ""} ${t.category || ""}`.toLowerCase();
    return hay.includes(q);
  }).slice(0, 10);
}

/**
 * Mounts a full-featured STAGE//OS Rich Text Editor inside containerEl.
 */
export function mountRichTextEditor(
  containerEl,
  {
    value = "",
    placeholder = "Escreva aqui... Use @ para mencionar ou / para templates",
    minHeight = 130,
    collabId = "",
    enableMentions = true,
    onChange = null
  } = {}
) {
  if (!containerEl) {
    return {
      getHtml: () => "",
      getText: () => "",
      setHtml: () => {},
      focus: () => {},
      destroy: () => {},
      el: null,
      surface: null
    };
  }

  ensureGlobalChecklistDelegation();

  const initialHtml = value
    ? (looksLikeHtml(value) ? sanitizeRichHtmlString(value) : renderRichHtml(value))
    : "";

  const wrap = document.createElement("div");
  wrap.className = "rt-editor-wrap";

  const toolbar = document.createElement("div");
  toolbar.className = "rt-toolbar";
  toolbar.innerHTML = `
    <div class="rt-tb-group">
      <button type="button" class="rt-btn" data-cmd="bold" title="Negrito (Ctrl+B)"><strong>B</strong></button>
      <button type="button" class="rt-btn" data-cmd="italic" title="Itálico (Ctrl+I)"><em>I</em></button>
      <button type="button" class="rt-btn" data-cmd="underline" title="Sublinhado (Ctrl+U)"><u>U</u></button>
      <button type="button" class="rt-btn" data-cmd="strikeThrough" title="Tachado"><s>S</s></button>
    </div>
    <span class="rt-tb-sep"></span>
    <div class="rt-tb-group">
      <button type="button" class="rt-btn" data-cmd="justifyLeft" title="Alinhar à esquerda">${svgIcon("align-left", 13)}</button>
      <button type="button" class="rt-btn" data-cmd="justifyCenter" title="Centralizar">${svgIcon("align-center", 13)}</button>
      <button type="button" class="rt-btn" data-cmd="justifyRight" title="Alinhar à direita">${svgIcon("align-right", 13)}</button>
      <button type="button" class="rt-btn" data-cmd="justifyFull" title="Justificar">${svgIcon("align-justify", 13)}</button>
    </div>
    <span class="rt-tb-sep"></span>
    <div class="rt-tb-group">
      <button type="button" class="rt-btn" data-cmd="insertUnorderedList" title="Lista com marcadores">${svgIcon("list-ul", 13)}</button>
      <button type="button" class="rt-btn" data-cmd="insertOrderedList" title="Lista numerada">${svgIcon("list-ol", 13)}</button>
      <button type="button" class="rt-btn" data-action="checklist" title="Inserir Checklist interativo">${svgIcon("checklist", 13)}</button>
    </div>
    <span class="rt-tb-sep"></span>
    <div class="rt-tb-group">
      <select class="rt-font-select" data-action="font" title="Família da fonte" style="height:26px;width:auto;max-width:124px;padding:0 6px;font-size:11.5px;flex-shrink:0;">
        ${RT_FONTS.map(f => `<option value="${esc(f.value)}">${esc(f.label)}</option>`).join("")}
      </select>
      <label class="rt-color-btn" title="Cor do texto" style="position:relative;display:inline-flex;flex-direction:column;align-items:center;justify-content:center;width:26px;height:26px;padding:0;overflow:hidden;cursor:pointer;flex-shrink:0;">
        <span style="font-size:12px;font-weight:800;line-height:1;">A</span>
        <span class="rt-color-bar" data-bar="fore" style="width:14px;height:3px;border-radius:2px;background:#00f0b5;margin-top:1px;"></span>
        <input type="color" data-action="foreColor" value="#00f0b5" style="position:absolute;inset:0;opacity:0;width:100%;height:100%;padding:0;margin:0;border:0;cursor:pointer;">
      </label>
      <label class="rt-color-btn" title="Cor de destaque (fundo)" style="position:relative;display:inline-flex;flex-direction:column;align-items:center;justify-content:center;width:26px;height:26px;padding:0;overflow:hidden;cursor:pointer;flex-shrink:0;">
        <span style="line-height:1;display:inline-flex;">${svgIcon("highlighter", 12)}</span>
        <span class="rt-color-bar" data-bar="hilite" style="width:14px;height:3px;border-radius:2px;background:#a855f7;margin-top:1px;"></span>
        <input type="color" data-action="hiliteColor" value="#a855f7" style="position:absolute;inset:0;opacity:0;width:100%;height:100%;padding:0;margin:0;border:0;cursor:pointer;">
      </label>
    </div>
    <span class="rt-tb-sep"></span>
    <div class="rt-tb-group">
      <button type="button" class="rt-btn" data-action="link" title="Inserir link clicável">${svgIcon("link", 13)}</button>
      <button type="button" class="rt-btn" data-action="emoji" title="Inserir emoji">${svgIcon("smile", 13)}</button>
      ${enableMentions ? `<button type="button" class="rt-btn" data-action="mention" title="Mencionar (@)">${svgIcon("at", 13)}</button>` : ""}
      <button type="button" class="rt-btn" data-action="slash" title="Inserir Template Rich Text (/)">${svgIcon("templates", 13)}</button>
      <button type="button" class="rt-btn" data-cmd="removeFormat" title="Limpar formatação">${svgIcon("eraser", 13)}</button>
    </div>
  `;

  const surface = document.createElement("div");
  surface.className = "rt-surface";
  surface.contentEditable = "true";
  surface.spellcheck = true;
  surface.setAttribute("role", "textbox");
  surface.setAttribute("aria-multiline", "true");
  surface.dataset.placeholder = placeholder;
  surface.style.minHeight = `${Math.max(72, Number(minHeight) || 130)}px`;
  if (collabId) surface.setAttribute("data-collab-id", collabId);
  surface.innerHTML = initialHtml;

  const footer = document.createElement("div");
  footer.className = "rt-footer";
  footer.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:4px 10px;font-size:10.5px;color:var(--muted);border-top:1px solid var(--border);font-family:var(--font-mono);";
  footer.innerHTML = `<span data-rt-hint>Use @ menções • / templates</span><span data-rt-count>0 palavras • 0 caracteres</span>`;

  wrap.appendChild(toolbar);
  wrap.appendChild(surface);
  wrap.appendChild(footer);

  const countEl = footer.querySelector("[data-rt-count]");
  const updateCounts = () => {
    if (!countEl) return;
    const txt = (surface.textContent || "").replace(/\u200B/g, "").trim();
    const chars = txt.length;
    const words = txt ? txt.split(/\s+/).filter(Boolean).length : 0;
    countEl.textContent = `${words} palavra${words === 1 ? "" : "s"} • ${chars} caractere${chars === 1 ? "" : "s"}`;
  };
  updateCounts();

  containerEl.innerHTML = "";
  containerEl.appendChild(wrap);

  // Floating popovers (@ mentions and / slash templates)
  let popupEl = null;
  let popupMode = null; // "mention" | "slash"
  let popupItems = [];
  let popupIdx = 0;
  let popupContext = null; // { textNode, startOffset, endOffset }
  let savedRange = null;

  function getHtml() {
    normalizeChecklistAttributes(surface);
    return sanitizeRichHtmlString(surface.innerHTML);
  }

  function emitChange() {
    updateCounts();
    if (typeof onChange === "function") {
      onChange(getHtml(), surface.textContent || "");
    }
  }
  surface._rtEmitChange = emitChange;

  function closeInlinePopup() {
    if (popupEl) {
      popupEl.remove();
      popupEl = null;
    }
    popupMode = null;
    popupItems = [];
    popupIdx = 0;
    popupContext = null;
  }

  function execFormat(cmd, val = null) {
    surface.focus();
    try {
      document.execCommand(cmd, false, val);
    } catch {}
    emitChange();
  }

  function insertChecklistItem() {
    surface.focus();
    const sel = window.getSelection();
    const selectedText = sel ? sel.toString().trim() : "";
    const { div, span } = createCheckItemNode(selectedText);

    if (sel && sel.rangeCount > 0 && surface.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const existingItem = range.commonAncestorContainer.nodeType === 1
        ? range.commonAncestorContainer.closest?.(".rt-check-item")
        : range.commonAncestorContainer.parentElement?.closest?.(".rt-check-item");
      if (existingItem && existingItem.parentNode) {
        existingItem.after(div);
      } else {
        range.insertNode(div);
      }
    } else {
      surface.appendChild(div);
    }

    const r = document.createRange();
    r.selectNodeContents(span);
    r.collapse(false);
    const s2 = window.getSelection();
    if (s2) {
      s2.removeAllRanges();
      s2.addRange(r);
    }
    emitChange();
  }

  function openLinkPrompt() {
    savedRange = saveSelectionRange(surface);
    const selectedText = savedRange ? savedRange.toString().trim() : "";
    const promptFn = window.stageUi?.promptModal;
    if (typeof promptFn !== "function") return;

    promptFn(
      "Inserir Link",
      "URL do link (https://...)",
      "https://exemplo.com",
      (rawUrl) => {
        const clean = String(rawUrl || "").trim();
        if (!clean) return;
        const href = /^https?:\/\//i.test(clean) || /^mailto:/i.test(clean) ? clean : `https://${clean}`;
        restoreSelectionRange(surface, savedRange);

        const a = document.createElement("a");
        a.href = href;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = selectedText || href;

        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && surface.contains(sel.getRangeAt(0).commonAncestorContainer)) {
          const range = sel.getRangeAt(0);
          range.deleteContents();
          range.insertNode(a);
          const space = document.createTextNode(" ");
          a.after(space);
          const nextRange = document.createRange();
          nextRange.setStartAfter(space);
          nextRange.collapse(true);
          sel.removeAllRanges();
          sel.addRange(nextRange);
        } else {
          surface.appendChild(a);
          surface.appendChild(document.createTextNode(" "));
        }
        emitChange();
      }
    );
  }

  function insertMentionIntoSurface(item) {
    if (!item || !popupContext) return;
    const { textNode, startOffset, endOffset } = popupContext;
    if (!textNode || !surface.contains(textNode)) {
      closeInlinePopup();
      return;
    }

    const fullText = textNode.nodeValue || "";
    const beforeStr = fullText.slice(0, startOffset);
    const afterStr = fullText.slice(endOffset);

    const tpl = document.createElement("template");
    tpl.innerHTML = formatMentionHtml(item.type, item.id, item.label);
    const mentionNode = tpl.content.firstElementChild;
    if (item.url) mentionNode.setAttribute("data-mention-url", item.url);

    const parent = textNode.parentNode;
    const beforeNode = document.createTextNode(beforeStr);
    const spaceAndAfter = document.createTextNode(" " + afterStr);

    parent.insertBefore(beforeNode, textNode);
    parent.insertBefore(mentionNode, textNode);
    parent.insertBefore(spaceAndAfter, textNode);
    parent.removeChild(textNode);

    const range = document.createRange();
    range.setStart(spaceAndAfter, 1);
    range.collapse(true);
    const sel = window.getSelection();
    if (sel) {
      sel.removeAllRanges();
      sel.addRange(range);
    }

    closeInlinePopup();
    emitChange();
  }

  function insertSlashTemplateIntoSurface(tplObj) {
    if (!tplObj || !popupContext) return;
    const { textNode, startOffset, endOffset } = popupContext;
    if (!textNode || !surface.contains(textNode)) {
      closeInlinePopup();
      return;
    }

    const fullText = textNode.nodeValue || "";
    const beforeStr = fullText.slice(0, startOffset);
    const afterStr = fullText.slice(endOffset);

    const safeHtml = sanitizeRichHtmlString(resolveTemplateVariables(tplObj.html || ""));
    const fragTpl = document.createElement("template");
    fragTpl.innerHTML = safeHtml;
    const frag = fragTpl.content;
    const lastInserted = frag.lastChild;

    const parent = textNode.parentNode;
    if (beforeStr) parent.insertBefore(document.createTextNode(beforeStr), textNode);
    parent.insertBefore(frag, textNode);
    const afterNode = document.createTextNode(afterStr || " ");
    parent.insertBefore(afterNode, textNode);
    parent.removeChild(textNode);

    const range = document.createRange();
    if (lastInserted && afterNode) {
      range.setStart(afterNode, 0);
      range.collapse(true);
      const sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }

    closeInlinePopup();
    emitChange();
  }

  function renderInlinePopup() {
    if (!popupItems.length) {
      closeInlinePopup();
      return;
    }
    if (!popupEl) {
      popupEl = document.createElement("div");
      popupEl.className = "mention-popup glass-strong";
      popupEl.style.zIndex = "4300";
      document.body.appendChild(popupEl);
    }

    popupEl.style.display = "flex";
    if (popupMode === "slash") {
      popupEl.innerHTML = popupItems.map((it, idx) => `
        <button type="button" class="mention-item ${idx === popupIdx ? "active" : ""}" data-rt-pidx="${idx}">
          <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:inline-flex;align-items:center;gap:6px;">
            ${svgIcon("templates", 13)}
            <strong class="mono">${esc(it.slash)}</strong>
            <span style="color:var(--muted);font-size:11.5px;">${esc(it.name)}</span>
          </span>
          <span class="chip" style="font-size:9.5px;flex-shrink:0;">${esc(it.category || "Template")}</span>
        </button>
      `).join("");
    } else {
      popupEl.innerHTML = popupItems.map((it, idx) => `
        <button type="button" class="mention-item ${idx === popupIdx ? "active" : ""}" data-rt-pidx="${idx}">
          <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:inline-flex;align-items:center;gap:6px;">
            ${it.icon} <strong>${esc(it.label)}</strong>
          </span>
          <span class="chip" style="font-size:9.5px;flex-shrink:0;">${esc(it.kind)}</span>
        </button>
      `).join("");
    }

    let anchorRect = surface.getBoundingClientRect();
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const rRect = sel.getRangeAt(0).getBoundingClientRect();
      if (rRect && (rRect.width > 0 || rRect.height > 0 || rRect.left > 0)) {
        anchorRect = rRect;
      }
    }

    const left = Math.max(10, Math.min(window.innerWidth - 330, anchorRect.left));
    const topBelow = anchorRect.bottom + 6;
    const top = topBelow + 240 > window.innerHeight ? Math.max(10, anchorRect.top - 244) : topBelow;
    popupEl.style.left = `${left}px`;
    popupEl.style.top = `${top}px`;

    popupEl.querySelectorAll("[data-rt-pidx]").forEach((btn) => {
      btn.onmousedown = (ev) => {
        ev.preventDefault();
        const chosen = popupItems[Number(btn.dataset.rtPidx)];
        if (popupMode === "slash") insertSlashTemplateIntoSurface(chosen);
        else insertMentionIntoSurface(chosen);
      };
    });
  }

  function checkInlineTriggers() {
    const sel = window.getSelection();
    if (!sel || !sel.isCollapsed || sel.rangeCount === 0) {
      closeInlinePopup();
      return;
    }
    const range = sel.getRangeAt(0);
    if (!surface.contains(range.startContainer) || range.startContainer.nodeType !== Node.TEXT_NODE) {
      closeInlinePopup();
      return;
    }
    const textNode = range.startContainer;
    const offset = range.startOffset;
    const slice = (textNode.nodeValue || "").slice(0, offset);

    // 1. Check '/' rich template trigger
    const slashMatch = slice.match(/(^|\s)\/([a-zA-Z0-9_-]{0,24})$/);
    if (slashMatch) {
      const query = slashMatch[2];
      popupMode = "slash";
      popupContext = { textNode, startOffset: offset - query.length - 1, endOffset: offset };
      popupIdx = 0;
      popupItems = getSlashTemplates(query);
      renderInlinePopup();
      return;
    }

    // 2. Check '@' mention trigger
    if (enableMentions) {
      const atMatch = slice.match(/(^|\s)@([^\s@]{0,24})$/);
      if (atMatch) {
        const query = atMatch[2];
        popupMode = "mention";
        popupContext = { textNode, startOffset: offset - query.length - 1, endOffset: offset };
        popupIdx = 0;
        popupItems = collectMentionEntities(query, { trigger: "@", limit: 12 });
        renderInlinePopup();
        return;
      }
    }

    closeInlinePopup();
  }

  // Toolbar bindings
  toolbar.querySelectorAll("[data-cmd]").forEach((btn) => {
    btn.onmousedown = (e) => {
      e.preventDefault();
      execFormat(btn.dataset.cmd);
    };
  });

  toolbar.querySelector('[data-action="checklist"]').onmousedown = (e) => {
    e.preventDefault();
    insertChecklistItem();
  };

  toolbar.querySelector('[data-action="link"]').onmousedown = (e) => {
    e.preventDefault();
    openLinkPrompt();
  };

  const emojiBtn = toolbar.querySelector('[data-action="emoji"]');
  emojiBtn.onmousedown = (e) => {
    e.preventDefault();
    savedRange = saveSelectionRange(surface);
    openFullEmojiPicker(emojiBtn, (em) => {
      restoreSelectionRange(surface, savedRange);
      try {
        document.execCommand("insertText", false, em);
      } catch {
        surface.appendChild(document.createTextNode(em));
      }
      emitChange();
    });
  };

  const mentionBtn = toolbar.querySelector('[data-action="mention"]');
  if (mentionBtn) {
    mentionBtn.onmousedown = (e) => {
      e.preventDefault();
      surface.focus();
      try { document.execCommand("insertText", false, "@"); } catch {}
      checkInlineTriggers();
    };
  }

  const slashBtn = toolbar.querySelector('[data-action="slash"]');
  if (slashBtn) {
    slashBtn.onmousedown = (e) => {
      e.preventDefault();
      surface.focus();
      try { document.execCommand("insertText", false, "/"); } catch {}
      checkInlineTriggers();
    };
  }

  const fontSel = toolbar.querySelector('[data-action="font"]');
  fontSel.onmousedown = () => { savedRange = saveSelectionRange(surface); };
  fontSel.onchange = () => {
    restoreSelectionRange(surface, savedRange);
    if (fontSel.value) execFormat("fontName", fontSel.value);
    else execFormat("removeFormat");
  };

  const foreInp = toolbar.querySelector('[data-action="foreColor"]');
  const foreBar = toolbar.querySelector('[data-bar="fore"]');
  foreInp.onmousedown = () => { savedRange = saveSelectionRange(surface); };
  foreInp.oninput = () => {
    if (foreBar) foreBar.style.background = foreInp.value;
    restoreSelectionRange(surface, savedRange);
    execFormat("foreColor", foreInp.value);
  };

  const hiInp = toolbar.querySelector('[data-action="hiliteColor"]');
  const hiBar = toolbar.querySelector('[data-bar="hilite"]');
  hiInp.onmousedown = () => { savedRange = saveSelectionRange(surface); };
  hiInp.oninput = () => {
    if (hiBar) hiBar.style.background = hiInp.value;
    restoreSelectionRange(surface, savedRange);
    surface.focus();
    const ok = document.execCommand("hiliteColor", false, hiInp.value);
    if (!ok) {
      try { document.execCommand("backColor", false, hiInp.value); } catch {}
    }
    emitChange();
  };

  surface.addEventListener("input", () => {
    checkInlineTriggers();
    emitChange();
  });

  surface.addEventListener("keydown", (e) => {
    if (popupEl && popupItems.length) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        popupIdx = (popupIdx + 1) % popupItems.length;
        renderInlinePopup();
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        popupIdx = (popupIdx - 1 + popupItems.length) % popupItems.length;
        renderInlinePopup();
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const chosen = popupItems[popupIdx];
        if (popupMode === "slash") insertSlashTemplateIntoSurface(chosen);
        else insertMentionIntoSurface(chosen);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closeInlinePopup();
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      const sel = window.getSelection();
      const anchor = sel?.anchorNode;
      const item = anchor?.nodeType === 1
        ? anchor.closest?.(".rt-check-item")
        : anchor?.parentElement?.closest?.(".rt-check-item");
      if (item && surface.contains(item)) {
        e.preventDefault();
        const txt = (item.querySelector(".rt-check-text")?.textContent || "").replace(/\u200B/g, "").trim();
        if (!txt) {
          const p = document.createElement("div");
          p.innerHTML = "<br>";
          item.replaceWith(p);
          const r = document.createRange();
          r.setStart(p, 0);
          r.collapse(true);
          sel.removeAllRanges();
          sel.addRange(r);
        } else {
          const { div, span } = createCheckItemNode("");
          item.after(div);
          const r = document.createRange();
          r.selectNodeContents(span);
          r.collapse(false);
          sel.removeAllRanges();
          sel.addRange(r);
        }
        emitChange();
      }
    }
  });

  surface.addEventListener("click", (e) => {
    const m = e.target.closest(".rt-mention");
    if (m) {
      e.preventDefault();
      e.stopPropagation();
      showMentionPopover(m);
    }
  });

  surface.addEventListener("paste", (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imgItem = items.find(it => it.type && it.type.startsWith("image/"));
    if (imgItem) {
      const file = imgItem.getAsFile();
      if (file && file.size <= 4 * 1024 * 1024) {
        e.preventDefault();
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result || "");
          if (!/^data:image\//i.test(dataUrl)) return;
          const imgHtml = `<img src="${dataUrl}" alt="Imagem colada" style="max-width:100%;height:auto;border-radius:8px;margin:6px 0;display:block;">`;
          surface.focus();
          try { document.execCommand("insertHTML", false, imgHtml); } catch {
            const img = document.createElement("img");
            img.src = dataUrl;
            img.alt = "Imagem colada";
            img.style.cssText = "max-width:100%;height:auto;border-radius:8px;margin:6px 0;display:block;";
            surface.appendChild(img);
          }
          emitChange();
        };
        reader.readAsDataURL(file);
        return;
      }
    }

    const html = e.clipboardData?.getData("text/html");
    const text = e.clipboardData?.getData("text/plain");
    if (html) {
      e.preventDefault();
      const safe = sanitizeRichHtmlString(html);
      try { document.execCommand("insertHTML", false, safe); } catch {
        document.execCommand("insertText", false, text || "");
      }
      emitChange();
    }
  });

  const onDocMouseDown = (e) => {
    if (popupEl && !popupEl.contains(e.target) && !surface.contains(e.target)) closeInlinePopup();
  };
  document.addEventListener("mousedown", onDocMouseDown);

  return {
    el: wrap,
    surface,
    getHtml,
    getText: () => (surface.textContent || "").trim(),
    setHtml(nextHtml) {
      surface.innerHTML = nextHtml
        ? (looksLikeHtml(nextHtml) ? sanitizeRichHtmlString(nextHtml) : renderRichHtml(nextHtml))
        : "";
      updateCounts();
    },
    focus: () => surface.focus(),
    destroy() {
      closeInlinePopup();
      closeFullEmojiPicker();
      document.removeEventListener("mousedown", onDocMouseDown);
      delete surface._rtEmitChange;
    }
  };
}
