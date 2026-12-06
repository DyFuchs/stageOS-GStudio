/**
 * STAGE//OS — Menu de contexto universal (v1.6)
 *  a) texto: copiar / colar / duplicar / excluir / salvar como template
 *  b) cabeçalho de janela: grupos, duplicar janela, duplicar grupo, fechar
 *  c) "Chamar aqui": notifica um membro (ou todos) levando ao item destacado
 */
import { store } from "./store.js";
import { esc } from "./utils/helpers.js";
import { svgIcon } from "./utils/icons.js";
import { MODULE_CATALOG } from "./templates.js";
import { collab } from "./collab.js";
import {
  duplicateFloatingWindow,
  duplicateWindowGroupWithWindows,
  getWindowGroups,
  createWindowGroup,
  addWindowToGroup,
  removeWindowFromGroup,
  minimizeFloatingWindow,
  closeFloatingWindow
} from "./utils/window-manager.js";

let menuEl = null;
let uiRef = null;
let lastEditable = null;

function closeMenu() {
  if (menuEl) {
    menuEl.remove();
    menuEl = null;
  }
}

function positionMenu(el, x, y) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const rect = el.getBoundingClientRect();
  el.style.left = `${Math.max(6, Math.min(vw - rect.width - 8, x))}px`;
  el.style.top = `${Math.max(6, Math.min(vh - rect.height - 8, y))}px`;
}

function showMenu(items, x, y) {
  closeMenu();
  const menu = document.createElement("div");
  menu.className = "stage-context-menu glass-strong";
  menu.setAttribute("role", "menu");
  menu.innerHTML = items.map((item, idx) => {
    if (item.separator) return `<div class="stage-ctx-sep"></div>`;
    if (item.header) return `<div class="stage-ctx-header">${esc(item.header)}</div>`;
    return `<button type="button" role="menuitem" class="stage-ctx-item ${item.danger ? "danger" : ""}" data-ctx-idx="${idx}" ${item.disabled ? "disabled" : ""}>
      <span class="stage-ctx-icon">${item.icon || ""}</span>
      <span>${esc(item.label)}</span>
      ${item.hint ? `<span class="stage-ctx-hint">${esc(item.hint)}</span>` : ""}
    </button>`;
  }).join("");
  document.body.appendChild(menu);
  menuEl = menu;
  positionMenu(menu, x, y);
  menu.querySelectorAll("[data-ctx-idx]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const item = items[Number(btn.dataset.ctxIdx)];
      closeMenu();
      try { item?.onClick?.(); } catch (err) { console.warn("[context-menu]", err); }
    };
  });
  return menu;
}

function editableFrom(el) {
  if (!el || !el.closest) return null;
  return el.closest("input, textarea, [contenteditable='true'], [contenteditable='']");
}

function hasTextSelection() {
  const sel = window.getSelection?.();
  return Boolean(sel && sel.rangeCount && !sel.isCollapsed && String(sel).trim());
}

function selectionText() {
  const sel = window.getSelection?.();
  return sel && !sel.isCollapsed ? String(sel) : "";
}

function insertTextAtSelection(text) {
  if (!text) return;
  if (document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) {
    const el = document.activeElement;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    el.setRangeText(text + text, start, end, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return;
  }
  document.execCommand("insertText", false, text + text);
}

function textMenu(x, y) {
  const isEditable = Boolean(lastEditable);
  const selText = selectionText();
  const hasSel = Boolean(selText.trim());
  const items = [
    { label: "Copiar", icon: svgIcon("copy", 13), hint: "Ctrl+C", onClick: () => document.execCommand("copy") },
    { label: "Colar", icon: svgIcon("clipboard", 13), hint: "Ctrl+V", disabled: !isEditable, onClick: () => document.execCommand("paste") },
    { separator: true },
    {
      label: "Duplicar trecho",
      icon: svgIcon("duplicate", 13),
      disabled: !isEditable || !hasSel,
      onClick: () => insertTextAtSelection(selText)
    },
    {
      label: "Excluir trecho",
      icon: svgIcon("trash", 13),
      danger: true,
      disabled: !isEditable || !hasSel,
      onClick: () => document.execCommand("delete")
    },
    { separator: true },
    {
      label: "Salvar como template",
      icon: svgIcon("templates", 13),
      disabled: !hasSel,
      onClick: () => {
        sessionStorage.setItem("stageos_tpl_prefill", JSON.stringify({
          text: selText,
          html: esc(selText).replace(/\n/g, "<br>"),
          at: Date.now()
        }));
        if (typeof window.navigateTo === "function") window.navigateTo("templates");
        uiRef?.toast?.("Trecho enviado para Templates — revise e salve.");
      }
    }
  ];
  showMenu(items, x, y);
}

function windowMenu(headerEl, x, y) {
  const winEl = headerEl.closest(".ufw-window");
  const winId = winEl?.dataset?.ufwId;
  if (!winId) return;
  const groups = getWindowGroups();
  const currentGroup = groups.find(g => g.windowIds.includes(winId));
  const items = [
    { label: "Duplicar janela", icon: svgIcon("duplicate", 13), onClick: () => duplicateFloatingWindow(winId) },
    { label: "Minimizar janela", icon: svgIcon("minus", 13), onClick: () => minimizeFloatingWindow(winId) },
    { separator: true },
    { header: "GRUPO DE JANELAS" }
  ];

  if (currentGroup) {
    items.push({
      label: `Sair do grupo "${currentGroup.name}"`,
      icon: svgIcon("unlink", 13),
      onClick: () => removeWindowFromGroup(currentGroup.id, winId)
    });
  }
  groups.forEach(g => {
    if (g.windowIds.includes(winId)) return;
    items.push({
      label: `Adicionar ao grupo "${g.name}"`,
      icon: svgIcon("magnet", 13),
      onClick: () => addWindowToGroup(winId, g.id)
    });
  });
  if (currentGroup) {
    items.push({
      label: "Duplicar grupo (com janelas)",
      icon: svgIcon("layers", 13),
      onClick: () => {
        duplicateWindowGroupWithWindows(currentGroup.id);
        uiRef?.toast?.(`Grupo "${currentGroup.name}" duplicado.`);
      }
    });
  }
  items.push({
    label: "Novo grupo com esta janela",
    icon: svgIcon("plus", 13),
    onClick: () => {
      const name = window.prompt("Nome do novo grupo:", "Grupo de Trabalho");
      if (!name) return;
      createWindowGroup(name, [winId]);
      uiRef?.toast?.(`Grupo "${name}" criado.`);
    }
  });
  items.push({ separator: true });
  items.push({
    label: "Fechar janela",
    danger: true,
    icon: svgIcon("close", 13),
    onClick: () => closeFloatingWindow(winId)
  });
  showMenu(items, x, y);
}

const TARGET_SELECTOR = [
  "[data-collab-id]",
  "[data-task-id]",
  "[data-note-id]",
  "[data-event-id]",
  "[data-crm-id]",
  "[data-file-id]",
  "[data-member-card]",
  "[data-tag-id]",
  "[data-finance-id]"
].join(",");

function resolveTarget(el) {
  const holder = el?.closest?.(TARGET_SELECTOR);
  if (!holder) {
    const label = MODULE_CATALOG.find(m => m.id === store.state.activeModule)?.label || "Visão atual";
    return { targetId: null, label, module: store.state.activeModule || "overview" };
  }
  const collabId = holder.dataset.collabId || null;
  const rawId = holder.dataset.taskId || holder.dataset.noteId || holder.dataset.eventId ||
    holder.dataset.crmId || holder.dataset.fileId || holder.dataset.memberCard ||
    holder.dataset.tagId || holder.dataset.financeId || null;
  const targetId = collabId || (rawId ? `${store.state.activeModule}-${rawId}` : null);
  const titleEl = holder.querySelector("strong, h3, h4, .card-title");
  const label = (titleEl?.textContent || holder.textContent || "").trim().replace(/\s+/g, " ").slice(0, 80);
  return { targetId, label: label || "Item", module: store.state.activeModule || "overview" };
}

function openCallHereModal(target) {
  const proj = store.getActiveProject();
  const members = (proj?.team?.members || []).filter(m => !m.isLocalOwner);
  const peers = [...collab.peers.values()];
  const candidates = [];
  const seen = new Set();
  members.forEach(m => {
    const key = m.userId || m.name;
    if (!key || seen.has(key)) return;
    seen.add(key);
    candidates.push({ key, name: m.name, online: peers.some(p => p.user?.userId === m.userId || p.user?.name === m.name) });
  });
  peers.forEach(p => {
    const key = p.user?.userId || p.user?.name;
    if (!key || seen.has(key)) return;
    seen.add(key);
    candidates.push({ key, name: p.user?.name || "Colaborador", online: true });
  });

  uiRef.openModal("Chamar aqui", `
    <div class="info-banner">
      ${svgIcon("map-pin", 14)} <strong>${esc(target.label)}</strong>
      <div style="font-size:11.5px;color:var(--muted);margin-top:2px;">
        ${esc(MODULE_CATALOG.find(m => m.id === target.module)?.label || target.module)}
        ${target.targetId ? `• ${esc(target.targetId)}` : "• o item será aberto pelo módulo"}
      </div>
    </div>
    <div class="section-micro"><span>CHAMAR QUEM?</span></div>
    <div style="display:flex;flex-direction:column;gap:5px;max-height:220px;overflow-y:auto;">
      ${candidates.length ? candidates.map(c => `
        <label style="display:flex;align-items:center;gap:8px;padding:7px 9px;border:1px solid var(--border);border-radius:8px;cursor:pointer;">
          <input type="checkbox" data-call-to="${esc(c.key)}" ${c.online ? "checked" : ""}>
          <span style="flex:1;">${esc(c.name)}</span>
          <span class="chip ${c.online ? "chip-cyan" : ""}" style="font-size:10px;">${c.online ? "online" : "offline"}</span>
        </label>
      `).join("") : `<div style="color:var(--muted);font-size:12.5px;">Nenhum membro na equipe.</div>`}
    </div>
    <label style="display:flex;align-items:center;gap:8px;margin-top:10px;">
      <input type="checkbox" id="callAll"> Chamar toda a equipe (@all)
    </label>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
      <button type="button" class="btn btn-ghost" id="callCancel">Cancelar</button>
      <button type="button" class="btn btn-neon" id="callGo">${svgIcon("zap", 13)} Chamar</button>
    </div>
  `, (body) => {
    body.querySelector("#callCancel").onclick = () => uiRef.closeModal();
    body.querySelector("#callGo").onclick = () => {
      const all = body.querySelector("#callAll").checked;
      const to = all ? ["all"] : [...body.querySelectorAll("[data-call-to]:checked")].map(x => x.dataset.callTo);
      if (!to.length) {
        uiRef.toast("Selecione ao menos uma pessoa (ou marque @all).");
        return;
      }
      if (!collab.connectedWs) {
        uiRef.toast("Conecte-se a uma sala para chamar alguém.");
        return;
      }
      collab.sendCallHere({ module: target.module, targetId: target.targetId, label: target.label, to });
      uiRef.closeModal();
      uiRef.toast(all ? "Chamado para toda a equipe." : "Convite enviado.");
    };
  });
}

function genericMenu(el, x, y) {
  const target = resolveTarget(el);
  const items = [
    {
      label: "Chamar aqui",
      icon: svgIcon("map-pin", 13),
      hint: "notificar",
      onClick: () => openCallHereModal(target)
    },
    {
      label: "Copiar nome do item",
      icon: svgIcon("copy", 13),
      onClick: async () => {
        try { await navigator.clipboard.writeText(target.label); uiRef?.toast?.("Nome copiado."); } catch (_) {}
      }
    }
  ];
  if (hasTextSelection()) {
    items.push({ separator: true });
    items.push({
      label: "Salvar seleção como template",
      icon: svgIcon("templates", 13),
      onClick: () => {
        const text = selectionText();
        if (!text.trim()) return;
        sessionStorage.setItem("stageos_tpl_prefill", JSON.stringify({
          text,
          html: esc(text).replace(/\n/g, "<br>"),
          at: Date.now()
        }));
        if (typeof window.navigateTo === "function") window.navigateTo("templates");
        uiRef?.toast?.("Trecho enviado para Templates.");
      }
    });
  }
  showMenu(items, x, y);
}

export function initContextMenu(ui) {
  uiRef = ui || window.stageUi;
  if (!uiRef) return;

  document.addEventListener("focusin", (e) => {
    const ed = editableFrom(e.target);
    if (ed) lastEditable = ed;
  });

  document.addEventListener("contextmenu", (e) => {
    // Campos nativos (senha/número) mantêm o menu do sistema.
    if (e.target?.closest?.("input[type='password'], input[type='number'], input[type='date'], input[type='color'], video, audio")) return;

    const header = e.target?.closest?.(".ufw-header");
    if (header) {
      e.preventDefault();
      windowMenu(header, e.clientX, e.clientY);
      return;
    }

    const ed = editableFrom(e.target);
    const selectionInEditable = ed && (ed === document.activeElement || ed.contains(document.activeElement));
    if (ed || selectionInEditable || hasTextSelection()) {
      e.preventDefault();
      textMenu(e.clientX, e.clientY);
      return;
    }

    e.preventDefault();
    genericMenu(e.target, e.clientX, e.clientY);
  });

  document.addEventListener("mousedown", (e) => {
    if (menuEl && !menuEl.contains(e.target)) closeMenu();
  });
  document.addEventListener("scroll", closeMenu, true);
  window.addEventListener("resize", closeMenu);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMenu();
  });
}
