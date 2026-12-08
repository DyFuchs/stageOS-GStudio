/**
 * Notifications Center Module
 * - Uses reactive `store.state.notifications` (never stale state references)
 * - Unread count red badge on topbar bell + red dot per unread item
 * - Single-click on a notification marks it as read (local silent save)
 * - Crisp check icon button (✓) to mark as read / navigate to mention, task, or update items
 */
import { store } from "../store.js";
import { esc, uid } from "../utils/helpers.js";

let uiRef = null;
let initialized = false;
let notificationsPanel = null;
let notificationsButton = null;
let unreadCount = 0;
let isPanelOpen = false;
let clickOutsideHandler = null;
let keydownHandler = null;
let focusedItemIndex = -1;

// Runtime-only callbacks (never serialized into localStorage)
const runtimeCallbacks = new Map();

export function initNotifications(ui) {
  uiRef = ui || window.stageUi || null;
  if (!Array.isArray(store.state.notifications)) {
    store.state.notifications = [];
  }

  createNotificationsButton();
  updateUnreadCount();

  if (!initialized) {
    initialized = true;
    store.subscribe(() => {
      updateUnreadCount();
      if (isPanelOpen) renderNotificationsPanel();
    });
  }
}

function createNotificationsButton() {
  const topbarRight = document.querySelector(".topbar-right");
  if (!topbarRight) return;

  const existing = document.getElementById("notificationsBtn");
  if (existing) {
    notificationsButton = existing;
    return;
  }

  notificationsButton = document.createElement("button");
  notificationsButton.id = "notificationsBtn";
  notificationsButton.type = "button";
  notificationsButton.className = "icon-btn notifications-btn";
  notificationsButton.title = "Notificações";
  notificationsButton.setAttribute("aria-label", "Notificações");
  notificationsButton.setAttribute("aria-expanded", "false");
  notificationsButton.innerHTML = `
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path>
      <path d="M13.73 21a2 2 0 0 1-3.46 0"></path>
    </svg>
    <span class="notif-badge" id="notifBadge"></span>
  `;

  notificationsButton.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleNotificationsPanel();
  });
  const slot = document.getElementById("topbarNotifSlot");
  if (slot) slot.appendChild(notificationsButton);
  else topbarRight.insertBefore(notificationsButton, topbarRight.firstChild);
}

function updateUnreadCount() {
  const list = Array.isArray(store.state.notifications) ? store.state.notifications : [];
  unreadCount = list.filter(n => !n.read).length;

  const badge = document.getElementById("notifBadge");
  if (badge) {
    badge.textContent = unreadCount > 99 ? "99+" : String(unreadCount);
    badge.classList.toggle("visible", unreadCount > 0);
  }
}

function toggleNotificationsPanel() {
  if (isPanelOpen) closeNotificationsPanel();
  else openNotificationsPanel();
}

function openNotificationsPanel() {
  if (notificationsPanel) return;

  isPanelOpen = true;
  notificationsButton?.setAttribute("aria-expanded", "true");
  notificationsButton?.classList.add("active");

  notificationsPanel = document.createElement("div");
  notificationsPanel.id = "notificationsPanel";
  notificationsPanel.className = "notifications-panel";
  notificationsPanel.setAttribute("role", "dialog");
  notificationsPanel.setAttribute("aria-label", "Central de notificações");

  notificationsPanel.innerHTML = `
    <div class="notif-panel-header">
      <h3>Notificações</h3>
      <button type="button" id="markAllReadBtn" class="btn btn-sm btn-ghost">Marcar todas como lidas</button>
    </div>
    <div class="notif-panel-list" id="notifPanelList"></div>
    <div class="notif-panel-footer">
      <span style="font-size:11px;color:var(--muted);" id="notifCountFooter">0 notificações</span>
      <button type="button" id="clearAllBtn" class="btn btn-sm btn-ghost btn-danger">Limpar tudo</button>
    </div>
  `;

  document.body.appendChild(notificationsPanel);

  notificationsPanel.querySelector("#markAllReadBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    markAllAsRead();
  });
  notificationsPanel.querySelector("#clearAllBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    clearAllNotifications();
  });

  renderNotificationsPanel();

  focusedItemIndex = -1;
  keydownHandler = (e) => {
    if (!notificationsPanel) return;
    if (e.key === "Escape") {
      closeNotificationsPanel();
      return;
    }
    const items = notificationsPanel.querySelectorAll(".notif-item");
    if (!items.length) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusedItemIndex = Math.min(focusedItemIndex + 1, items.length - 1);
      updateKeyboardFocus(items);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusedItemIndex = Math.max(focusedItemIndex - 1, 0);
      updateKeyboardFocus(items);
    } else if (e.key === "Enter" && focusedItemIndex >= 0 && items[focusedItemIndex]) {
      e.preventDefault();
      const navBtn = items[focusedItemIndex].querySelector(".notif-nav-btn");
      if (navBtn) navBtn.click();
      else items[focusedItemIndex].click();
    }
  };
  document.addEventListener("keydown", keydownHandler);

  clickOutsideHandler = (e) => {
    if (notificationsPanel && !notificationsPanel.contains(e.target) && !notificationsButton?.contains(e.target)) {
      closeNotificationsPanel();
    }
  };
  setTimeout(() => document.addEventListener("click", clickOutsideHandler), 0);
}

function closeNotificationsPanel() {
  if (!notificationsPanel) return;

  isPanelOpen = false;
  notificationsButton?.setAttribute("aria-expanded", "false");
  notificationsButton?.classList.remove("active");

  notificationsPanel.remove();
  notificationsPanel = null;

  if (clickOutsideHandler) {
    document.removeEventListener("click", clickOutsideHandler);
    clickOutsideHandler = null;
  }
  if (keydownHandler) {
    document.removeEventListener("keydown", keydownHandler);
    keydownHandler = null;
  }
  focusedItemIndex = -1;
}

function hasNavigationAction(notif) {
  if (!notif) return false;
  if (runtimeCallbacks.has(notif.id)) return true;
  if (notif.navTarget) return true;
  return notif.type === "mention" || notif.type === "task" || notif.type === "update" || notif.type === "call";
}

function renderNotificationsPanel() {
  if (!notificationsPanel) return;
  const listEl = notificationsPanel.querySelector("#notifPanelList");
  const markAllBtn = notificationsPanel.querySelector("#markAllReadBtn");
  const footerCount = notificationsPanel.querySelector("#notifCountFooter");
  if (!listEl) return;

  const items = Array.isArray(store.state.notifications) ? [...store.state.notifications] : [];
  items.sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));

  if (markAllBtn) markAllBtn.disabled = unreadCount === 0;
  if (footerCount) {
    footerCount.textContent = items.length === 1
      ? "1 notificação"
      : `${items.length} notificações${unreadCount > 0 ? ` • ${unreadCount} não lida(s)` : ""}`;
  }

  if (items.length === 0) {
    listEl.innerHTML = `
      <div class="notif-empty">
        <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path>
          <path d="M13.73 21a2 2 0 0 1-3.46 0"></path>
        </svg>
        <p style="margin:0;">Nenhuma notificação por aqui.</p>
      </div>
    `;
    focusedItemIndex = -1;
    return;
  }

  listEl.innerHTML = items.map(notif => {
    const canNav = hasNavigationAction(notif);
    const navHint = notif.type === "update"
      ? "Ir para Versões"
      : notif.type === "task"
        ? "Ir para Tarefas"
        : notif.type === "mention"
          ? "Ir para a menção"
          : notif.type === "call"
            ? "Ir para o item chamado"
            : "Abrir";
    const actionHint = canNav
      ? (notif.read ? navHint : `Marcar como lida • ${navHint}`)
      : "Marcar como lida";
    const showActionBtn = canNav || !notif.read;

    return `
      <div class="notif-item ${notif.read ? "read" : "unread"} ${esc(notif.type || "info")}" data-id="${esc(notif.id)}" tabindex="0" title="${notif.read ? "Lida" : "Clique para marcar como lida"}">
        <div class="notif-icon">${getNotifIcon(notif.type)}</div>
        <div class="notif-content">
          <div class="notif-title">${esc(notif.title)}</div>
          <div class="notif-message">${esc(notif.message)}</div>
          <div class="notif-time">${formatTime(notif.timestamp)}</div>
        </div>
        <div class="notif-right">
          ${!notif.read ? `<span class="notif-unread-dot" title="Não lida"></span>` : ""}
          ${showActionBtn ? `<button type="button" class="notif-nav-btn notif-check-btn ${notif.read ? "is-read" : ""}" data-notif-nav="${esc(notif.id)}" data-can-nav="${canNav ? "1" : "0"}" title="${esc(actionHint)}" aria-label="${esc(actionHint)}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg></button>` : ""}
        </div>
      </div>
    `;
  }).join("");

  // Single click on item marks it as read ONLY (without unexpected navigation)
  listEl.querySelectorAll(".notif-item").forEach(item => {
    item.addEventListener("click", () => {
      markAsRead(item.dataset.id);
    });
  });

  // Crisp check button (✓): marks as read and navigates when item has a destination
  listEl.querySelectorAll("[data-notif-nav]").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.notifNav;
      const canNav = btn.dataset.canNav === "1";
      const notif = (store.state.notifications || []).find(n => n.id === id);
      markAsRead(id);
      if (canNav) navigateFromNotification(notif);
    });
  });

  const renderedItems = listEl.querySelectorAll(".notif-item");
  if (focusedItemIndex >= 0 && focusedItemIndex < renderedItems.length) {
    updateKeyboardFocus(renderedItems);
  }
}

function updateKeyboardFocus(items) {
  items.forEach((item, idx) => {
    const active = idx === focusedItemIndex;
    item.classList.toggle("focused", active);
    if (active) item.scrollIntoView({ block: "nearest", behavior: "smooth" });
  });
}

async function navigateFromNotification(notif) {
  if (!notif) return;
  closeNotificationsPanel();

  const cb = runtimeCallbacks.get(notif.id);
  if (typeof cb === "function") {
    try { cb(notif); } catch (err) { console.warn("[notifications] callback error:", err); }
    return;
  }

  const nav = window.navigateTo;
  if (typeof nav !== "function") return;

  if (notif.navTarget?.module) {
    nav(notif.navTarget.module, notif.navTarget.targetId || null, notif.navTarget.options || {});
    return;
  }

  switch (notif.type) {
    case "update":
      nav("settings", null, { settingsTab: "versoes" });
      break;
    case "task": {
      const taskId = notif.meta?.taskId || null;
      nav("tasks", taskId ? `task-${taskId}` : null);
      if (taskId) {
        setTimeout(async () => {
          try {
            const proj = store.getActiveProject();
            const task = proj?.tasks?.find(t => t.id === taskId);
            if (task) {
              const { openTaskModal } = await import("./tasks.js");
              openTaskModal(task, uiRef || window.stageUi);
            }
          } catch (_) {}
        }, 120);
      }
      break;
    }
    case "mention": {
      if (notif.meta?.module === "ai" || /chat\s*ia|agente|mensagens/i.test(`${notif.title} ${notif.message}`)) {
        nav("ai");
        break;
      }
      const match = String(notif.message || "").match(/@([\wÀ-ÿ.-]+)/);
      if (match?.[1]) {
        nav("ai", null, { chatUser: match[1] });
      } else {
        nav("ai");
      }
      break;
    }
    default:
      break;
  }
}

function getNotifIcon(type) {
  const icons = {
    info: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>',
    success: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>',
    warning: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>',
    error: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>',
    mention: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"></circle><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94"></path></svg>',
    task: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 11l3 3L22 4"></path><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path></svg>',
    update: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>',
    call: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15.05 5A5 5 0 0 1 19 8.95M15.05 1A9 9 0 0 1 23 8.94m-1 7.98v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.9.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"></path></svg>',
    system: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2"></rect><path d="M8 21h8"></path><path d="M12 17v4"></path></svg>'
  };
  return icons[type] || icons.info;
}

function formatTime(timestamp) {
  const date = new Date(timestamp || Date.now());
  const diff = Date.now() - date.getTime();
  if (diff < 60000) return "agora";
  if (diff < 3600000) return `${Math.floor(diff / 60000)}min`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h`;
  if (diff < 604800000) return `${Math.floor(diff / 86400000)}d`;
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

function markAsRead(id) {
  const notif = (store.state.notifications || []).find(n => n.id === id);
  if (notif && !notif.read) {
    notif.read = true;
    store.save(false, true);
    updateUnreadCount();
    if (isPanelOpen) renderNotificationsPanel();
  }
}

function markAllAsRead() {
  let changed = false;
  (store.state.notifications || []).forEach(n => {
    if (!n.read) {
      n.read = true;
      changed = true;
    }
  });
  if (changed) {
    store.save(false, true);
    updateUnreadCount();
    if (isPanelOpen) renderNotificationsPanel();
  }
}

function clearAllNotifications() {
  store.state.notifications = [];
  runtimeCallbacks.clear();
  store.save(false, true);
  updateUnreadCount();
  closeNotificationsPanel();
}

export function notify({ title, message, type = "info", onClick = null, persistent = false, meta = null, navTarget = null }) {
  if (!Array.isArray(store.state.notifications)) store.state.notifications = [];

  const id = uid("notif");
  const notification = {
    id,
    title: String(title || "Notificação"),
    message: String(message || ""),
    type,
    timestamp: new Date().toISOString(),
    read: false,
    persistent: Boolean(persistent),
    meta: meta || null,
    navTarget: navTarget || null
  };

  if (typeof onClick === "function") {
    runtimeCallbacks.set(id, onClick);
  }

  store.state.notifications.unshift(notification);
  if (store.state.notifications.length > 100) {
    const removed = store.state.notifications.splice(100);
    removed.forEach(r => runtimeCallbacks.delete(r.id));
  }

  // Local silent save so notifications never force full shell re-render or broadcast local state
  store.save(false, true);
  updateUnreadCount();
  if (isPanelOpen) renderNotificationsPanel();

  return id;
}

export function notifyInfo(title, message, onClick) { return notify({ title, message, type: "info", onClick }); }
export function notifySuccess(title, message, onClick) { return notify({ title, message, type: "success", onClick }); }
export function notifyWarning(title, message, onClick) { return notify({ title, message, type: "warning", onClick }); }
export function notifyError(title, message, onClick) { return notify({ title, message, type: "error", onClick }); }
export function notifyMention(title, message, onClick, meta = null) { return notify({ title, message, type: "mention", onClick, meta }); }
export function notifyCall(title, message, navTarget = null) { return notify({ title, message, type: "call", navTarget, meta: { kind: "call" } }); }
export function notifyTask(title, message, onClick, meta = null) { return notify({ title, message, type: "task", onClick, meta }); }
export function notifyUpdate(title, message, onClick) { return notify({ title, message, type: "update", onClick }); }
export function notifySystem(title, message, onClick) { return notify({ title, message, type: "system", onClick }); }

export function getUnreadCount() { return unreadCount; }
export function getNotifications() { return store.state.notifications || []; }
