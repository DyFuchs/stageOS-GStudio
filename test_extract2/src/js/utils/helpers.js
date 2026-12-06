/**
 * Shared DOM, formatting, Markdown, and UI utility helpers for STAGE//OS.
 * Eliminates duplicated esc(), fmtBRL(), Markdown sanitizers, and resize logic.
 */

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, m => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[m]));
}

export function fmtBRL(v) {
  return Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function uid(prefix = "ID") {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Generates next sequential ID like "T08" or "F12" safely even after deletions.
 */
export function nextSeqId(items = [], prefix = "T") {
  let maxNum = 0;
  const rx = new RegExp(`^${prefix}(\\d+)$`, "i");
  for (const it of items) {
    const m = String(it?.id || "").match(rx);
    if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
  }
  const next = maxNum + 1;
  return `${prefix}${String(next).padStart(2, "0")}`;
}

/**
 * Parses YYYY-MM-DD in local timezone to avoid UTC off-by-one day shifts in Brazil.
 */
export function parseLocalDate(ymd) {
  if (!ymd) return null;
  const m = String(ymd).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(ymd);
  return isNaN(d.getTime()) ? null : d;
}

export function todayLocalYMD() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function normalizeAgentText(text) {
  return String(text ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\\n/g, "\n")
    .normalize("NFC");
}

/**
 * Renders Markdown + safe HTML via marked + DOMPurify, and optionally transforms
 * @mentions / #tags ONLY inside text nodes (never escaping HTML tags!).
 */
export function renderSafeMarkdown(raw, { transformMentions = null } = {}) {
  const norm = normalizeAgentText(raw);
  const marked = window.marked;
  const DOMPurify = window.DOMPurify;

  let html = "";
  if (marked && DOMPurify) {
    const parsed = marked.parse(norm, {
      async: false,
      breaks: true,
      gfm: true
    });
    html = DOMPurify.sanitize(parsed, {
      ALLOWED_TAGS: [
        "p", "br", "strong", "b", "em", "i", "u", "s", "del", "code", "pre",
        "h1", "h2", "h3", "h4", "h5", "h6",
        "ul", "ol", "li", "blockquote", "a", "img", "hr",
        "table", "thead", "tbody", "tr", "th", "td", "div", "span"
      ],
      ALLOWED_ATTR: ["href", "target", "rel", "src", "alt", "title", "class"],
      ALLOW_DATA_ATTR: false,
      KEEP_CONTENT: true
    });
  } else {
    html = `<p>${esc(norm).replace(/\n/g, "<br>")}</p>`;
  }

  // Enforce safe external links + optional DOM text-node mention transformation
  const tpl = document.createElement("template");
  tpl.innerHTML = html;

  tpl.content.querySelectorAll("a").forEach(a => {
    const href = a.getAttribute("href") || "";
    if (/^https?:\/\//i.test(href)) {
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
    } else if (!href.startsWith("#")) {
      a.removeAttribute("href");
    }
  });

  if (typeof transformMentions === "function") {
    const walker = document.createTreeWalker(tpl.content, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || parent.closest("code, pre, a")) continue;
      if (node.nodeValue && /[@#]/.test(node.nodeValue)) {
        textNodes.push(node);
      }
    }
    for (const tn of textNodes) {
      const replaced = transformMentions(tn.nodeValue);
      if (replaced !== esc(tn.nodeValue)) {
        const span = document.createElement("span");
        span.innerHTML = replaced;
        tn.replaceWith(...span.childNodes);
      }
    }
  }

  return tpl.innerHTML;
}

/**
 * Leak-free resizable split panel (horizontal sidebar + optional vertical height resize).
 */
export function bindPanelResize({
  handle,
  sidebar,
  container,
  storageKey,
  minWidth = 180,
  maxWidth = 440,
  defaultWidth = 265,
  vHandle = null,
  heightStorageKey = null,
  minHeight = 360,
  maxHeight = 1100
}) {
  if (!container) return;

  if (handle && sidebar) {
    const savedW = parseInt(localStorage.getItem(storageKey) || "", 10);
    const initialW = (!isNaN(savedW) && savedW >= minWidth && savedW <= maxWidth) ? savedW : defaultWidth;
    container.style.gridTemplateColumns = `${initialW}px 8px minmax(0, 1fr)`;

    handle.onmousedown = (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = sidebar.getBoundingClientRect().width || initialW;
      handle.classList.add("dragging");
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      let finalW = startW;
      const onMove = (ev) => {
        finalW = Math.round(Math.max(minWidth, Math.min(maxWidth, startW + (ev.clientX - startX))));
        container.style.gridTemplateColumns = `${finalW}px 8px minmax(0, 1fr)`;
      };
      const onUp = () => {
        handle.classList.remove("dragging");
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        localStorage.setItem(storageKey, String(finalW));
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    };
  }

  if (vHandle && heightStorageKey) {
    const savedH = parseInt(localStorage.getItem(heightStorageKey) || "", 10);
    if (!isNaN(savedH) && savedH >= minHeight && savedH <= maxHeight) {
      container.style.height = `${savedH}px`;
    }
    vHandle.onmousedown = (e) => {
      e.preventDefault();
      const startY = e.clientY;
      const startH = container.getBoundingClientRect().height;
      vHandle.classList.add("dragging");
      document.body.style.cursor = "row-resize";
      document.body.style.userSelect = "none";

      let finalH = startH;
      const onMove = (ev) => {
        finalH = Math.round(Math.max(minHeight, Math.min(maxHeight, startH + (ev.clientY - startY))));
        container.style.height = `${finalH}px`;
      };
      const onUp = () => {
        vHandle.classList.remove("dragging");
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        localStorage.setItem(heightStorageKey, String(finalH));
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    };
  }
}
