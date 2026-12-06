/**
 * STAGE//OS Universal Floating Window Manager
 * Draggable, resizable, minimizable, magnetic-snapping floating windows
 * with persisted Window Groups synced to store.state.settings.windowGroups.
 */
import { store } from "../store.js";
import { esc, uid } from "./helpers.js";
import { svgIcon, hasIcon } from "./icons.js";

function renderWinIcon(icon, kind = "window") {
  if (icon && hasIcon(icon)) return svgIcon(icon, 15);
  if (icon && String(icon).trim().startsWith("<svg")) return icon;
  const kindMap = {
    tasks: "tasks", task: "tasks", crm: "crm", finance: "finance",
    calendar: "calendar", notes: "notes", note: "notes", files: "files",
    "tag-detail": "tags", "member-profile": "user", "rich-template": "templates"
  };
  return svgIcon(kindMap[kind] || "window", 15);
}

const SNAP_THRESHOLD = 18;
const SNAP_CLASSES = ["snap-edge-top", "snap-edge-bottom", "snap-edge-left", "snap-edge-right"];

const openWins = new Map(); // id -> WindowRecord
const windowOpeners = new Map(); // kind -> (itemId, meta) => void
const subscribers = new Set();
let layerEl = null;
let zCounter = 2510;
let cascadeStep = 0;

export function registerWindowOpener(kind, fn) {
  if (!kind || typeof fn !== "function") return;
  windowOpeners.set(String(kind), fn);
}

export function openWindowGroup(groupId) {
  const groups = ensureGroupsStore();
  const g = groups.find(x => x.id === groupId);
  if (!g || !Array.isArray(g.windowIds)) return false;
  let opened = 0;
  for (const wid of g.windowIds) {
    if (openWins.has(wid)) {
      restoreFloatingWindow(wid);
      opened++;
    } else {
      const meta = g.meta?.[wid];
      const opener = meta?.kind ? windowOpeners.get(meta.kind) : null;
      if (opener) {
        try {
          opener(meta.itemId || wid, meta);
          opened++;
        } catch (err) {
          console.error("[window-manager openWindowGroup]", err);
        }
      }
    }
  }
  return opened > 0;
}

function ensureLayer() {
  if (typeof document === "undefined") return null;
  if (layerEl && document.body.contains(layerEl)) return layerEl;
  layerEl = document.getElementById("ufwLayer");
  if (!layerEl) {
    layerEl = document.createElement("div");
    layerEl.id = "ufwLayer";
    layerEl.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2500;";
    document.body.appendChild(layerEl);
  }
  return layerEl;
}

function ensureGroupsStore() {
  if (!store.state.settings) store.state.settings = {};
  if (!Array.isArray(store.state.settings.windowGroups)) {
    store.state.settings.windowGroups = [];
  }
  return store.state.settings.windowGroups;
}

function persistGroups() {
  store.save(false, true);
}

function notifySubscribers() {
  const snapshot = getOpenWindows();
  const groups = getWindowGroups();
  for (const fn of subscribers) {
    try {
      fn({ windows: snapshot, groups, snapEnabled: isGlobalSnapEnabled() });
    } catch (err) {
      console.error("[window-manager subscriber error]", err);
    }
  }
  // Keep Acesso Rápido orb synced if available
  try { window.collab?.renderHub?.(); } catch {}
}

export function subscribeWindows(fn) {
  if (typeof fn !== "function") return () => {};
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

export function isGlobalSnapEnabled() {
  return Boolean(store.state.settings?.windowSnapEnabled);
}

export function setGlobalSnapEnabled(bool) {
  const next = Boolean(bool);
  if (!store.state.settings) store.state.settings = {};
  store.state.settings.windowSnapEnabled = next;
  for (const win of openWins.values()) {
    updateWindowHeaderControls(win);
  }
  persistGroups();
  notifySubscribers();
  return next;
}

export function getWindowGroups() {
  return ensureGroupsStore().map(g => ({
    id: g.id,
    name: g.name,
    favorite: Boolean(g.favorite),
    windowIds: Array.isArray(g.windowIds) ? [...g.windowIds] : [],
    meta: g.meta && typeof g.meta === "object" ? { ...g.meta } : {}
  }));
}

function findGroupForWindow(winId) {
  const groups = ensureGroupsStore();
  return groups.find(g => Array.isArray(g.windowIds) && g.windowIds.includes(winId)) || null;
}

function syncWindowMetaInGroups(win) {
  const groups = ensureGroupsStore();
  for (const g of groups) {
    if (Array.isArray(g.windowIds) && g.windowIds.includes(win.id)) {
      if (!g.meta || typeof g.meta !== "object") g.meta = {};
      g.meta[win.id] = { id: win.id, kind: win.kind, itemId: win.itemId || win.id, title: win.title, icon: win.icon };
    }
  }
}

export function createWindowGroup(name = "", winIds = []) {
  const groups = ensureGroupsStore();
  const uniqueIds = [...new Set((winIds || []).filter(Boolean).map(String))];
  const groupName = String(name || "").trim() || `Grupo ${groups.length + 1}`;

  // Remove these windows from any previous group so each window belongs to at most one group
  for (const g of groups) {
    if (Array.isArray(g.windowIds)) {
      g.windowIds = g.windowIds.filter(id => !uniqueIds.includes(id));
    }
  }

  const meta = {};
  for (const wid of uniqueIds) {
    const w = openWins.get(wid);
    if (w) meta[wid] = { kind: w.kind, title: w.title, icon: w.icon };
  }

  const group = {
    id: uid("wg-"),
    name: groupName,
    favorite: false,
    windowIds: uniqueIds,
    meta
  };
  groups.push(group);
  for (const win of openWins.values()) updateWindowHeaderControls(win);
  persistGroups();
  notifySubscribers();
  return group;
}

export function renameWindowGroup(gid, name) {
  const groups = ensureGroupsStore();
  const g = groups.find(x => x.id === gid);
  const clean = String(name || "").trim();
  if (!g || !clean) return false;
  g.name = clean;
  for (const win of openWins.values()) updateWindowHeaderControls(win);
  persistGroups();
  notifySubscribers();
  return true;
}

export function duplicateWindowGroup(gid) {
  const groups = ensureGroupsStore();
  const src = groups.find(x => x.id === gid);
  if (!src) return null;
  const copy = {
    id: uid("wg-"),
    name: `${src.name} (Cópia)`,
    favorite: false,
    windowIds: [...(src.windowIds || [])],
    meta: src.meta ? structuredClone(src.meta) : {}
  };
  groups.push(copy);
  persistGroups();
  notifySubscribers();
  return copy;
}

export function toggleFavoriteWindowGroup(gid) {
  const groups = ensureGroupsStore();
  const g = groups.find(x => x.id === gid);
  if (!g) return false;
  g.favorite = !g.favorite;
  persistGroups();
  notifySubscribers();
  return g.favorite;
}

export function deleteWindowGroup(gid) {
  const groups = ensureGroupsStore();
  const idx = groups.findIndex(x => x.id === gid);
  if (idx < 0) return false;
  groups.splice(idx, 1);
  for (const win of openWins.values()) updateWindowHeaderControls(win);
  persistGroups();
  notifySubscribers();
  return true;
}

export function removeWindowFromGroup(gid, winId) {
  const groups = ensureGroupsStore();
  const g = groups.find(x => x.id === gid);
  if (!g || !Array.isArray(g.windowIds)) return false;
  g.windowIds = g.windowIds.filter(id => id !== winId);
  if (g.meta) delete g.meta[winId];
  const win = openWins.get(winId);
  if (win) updateWindowHeaderControls(win);
  persistGroups();
  notifySubscribers();
  return true;
}

function linkWindowsIntoGroup(winA, winB) {
  if (!winA || !winB || winA.id === winB.id) return;
  const groups = ensureGroupsStore();
  const gA = findGroupForWindow(winA.id);
  const gB = findGroupForWindow(winB.id);

  if (gA && gB && gA.id === gB.id) return; // Already grouped together

  if (gB && !gA) {
    gB.windowIds.push(winA.id);
    if (!gB.meta) gB.meta = {};
    gB.meta[winA.id] = { kind: winA.kind, title: winA.title, icon: winA.icon };
  } else if (gA && !gB) {
    gA.windowIds.push(winB.id);
    if (!gA.meta) gA.meta = {};
    gA.meta[winB.id] = { kind: winB.kind, title: winB.title, icon: winB.icon };
  } else if (gA && gB) {
    // Merge gA into gB
    for (const wid of gA.windowIds) {
      if (!gB.windowIds.includes(wid)) gB.windowIds.push(wid);
    }
    gB.meta = { ...(gB.meta || {}), ...(gA.meta || {}) };
    const idx = groups.findIndex(x => x.id === gA.id);
    if (idx >= 0) groups.splice(idx, 1);
  } else {
    createWindowGroup(`Grupo ${groups.length + 1}`, [winB.id, winA.id]);
    return;
  }

  for (const win of openWins.values()) updateWindowHeaderControls(win);
  persistGroups();
  notifySubscribers();
}

function clearAllSnapHighlights() {
  for (const win of openWins.values()) {
    if (win.el) win.el.classList.remove(...SNAP_CLASSES);
  }
}

function clampRect(x, y, w, h) {
  const vw = Math.max(320, window.innerWidth || 1280);
  const vh = Math.max(240, window.innerHeight || 800);
  const clampedW = Math.min(w, vw - 16);
  const clampedH = Math.min(h, vh - 16);
  const clampedX = Math.max(8, Math.min(vw - Math.min(clampedW, 140), x));
  const clampedY = Math.max(8, Math.min(vh - 54, y));
  return { x: Math.round(clampedX), y: Math.round(clampedY), w: Math.round(clampedW), h: Math.round(clampedH) };
}

function applyWindowGeometry(win) {
  if (!win.el) return;
  win.el.style.left = `${win.x}px`;
  win.el.style.top = `${win.y}px`;
  win.el.style.width = `${win.width}px`;
  win.el.style.height = `${win.height}px`;
}

function updateWindowHeaderControls(win) {
  if (!win.el) return;
  const snapBtn = win.el.querySelector(".ufw-snap-btn");
  const grpBadge = win.el.querySelector(".ufw-group-badge");
  const globalSnap = isGlobalSnapEnabled();

  if (snapBtn) {
    snapBtn.style.display = globalSnap ? "inline-flex" : "none";
    snapBtn.classList.toggle("active", Boolean(win.snapEnabled));
    snapBtn.setAttribute("aria-pressed", String(Boolean(win.snapEnabled)));
    snapBtn.title = win.snapEnabled
      ? "Snap magnético ativo nesta janela (clique para desacoplar movimento)"
      : "Snap magnético desativado nesta janela (clique para reativar)";
  }

  const grp = findGroupForWindow(win.id);
  if (grpBadge) {
    if (grp) {
      grpBadge.innerHTML = `${svgIcon("magnet", 11)} ${esc(grp.name)}`;
      grpBadge.style.display = "inline-flex";
    } else {
      grpBadge.textContent = "";
      grpBadge.style.display = "none";
    }
  }
}

export function getOpenWindows() {
  return Array.from(openWins.values()).map(w => ({
    id: w.id,
    kind: w.kind,
    title: w.title,
    subtitle: w.subtitle,
    icon: w.icon,
    accent: w.accent,
    minimized: w.minimized,
    snapEnabled: w.snapEnabled,
    x: w.x,
    y: w.y,
    width: w.width,
    height: w.height,
    groupId: findGroupForWindow(w.id)?.id || null
  }));
}

export function focusFloatingWindow(id) {
  const win = openWins.get(id);
  if (!win || !win.el) return;
  zCounter += 1;
  win.el.style.zIndex = String(zCounter);
  for (const other of openWins.values()) {
    other.el?.classList.toggle("focused", other.id === id);
  }
}

export function duplicateFloatingWindow(id, { offset = 26 } = {}) {
  const win = openWins.get(id);
  if (!win) return null;
  const spec = win.spec || {};
  let n = 2;
  let newId = `${id}-copia`;
  while (openWins.has(newId)) newId = `${id}-copia-${n++}`;
  const handle = openFloatingWindow({
    ...spec,
    id: newId,
    itemId: spec.itemId || win.itemId,
    title: `${win.title} (Cópia)`,
    width: win.width,
    height: win.height
  });
  const copy = openWins.get(newId);
  if (copy) {
    copy.x = Math.max(8, Math.min(window.innerWidth - 120, win.x + offset));
    copy.y = Math.max(8, Math.min(window.innerHeight - 60, win.y + offset));
    applyWindowGeometry(copy);
    focusFloatingWindow(newId);
  }
  notifySubscribers();
  return handle;
}

export function addWindowToGroup(winId, groupId) {
  const groups = ensureGroupsStore();
  const g = groups.find(x => x.id === groupId);
  const win = openWins.get(winId);
  if (!g || !win) return false;
  for (const other of groups) {
    if (other.windowIds) other.windowIds = other.windowIds.filter(x => x !== winId);
  }
  if (!Array.isArray(g.windowIds)) g.windowIds = [];
  if (!g.windowIds.includes(winId)) g.windowIds.push(winId);
  if (!g.meta || typeof g.meta !== "object") g.meta = {};
  g.meta[winId] = { id: winId, kind: win.kind, itemId: win.itemId || winId, title: win.title, icon: win.icon };
  for (const w of openWins.values()) updateWindowHeaderControls(w);
  persistGroups();
  notifySubscribers();
  return true;
}

export function duplicateWindowGroupWithWindows(groupId) {
  const groups = ensureGroupsStore();
  const src = groups.find(x => x.id === groupId);
  if (!src) return null;
  const newIds = [];
  for (const wid of src.windowIds || []) {
    const win = openWins.get(wid);
    if (win) {
      const copy = duplicateFloatingWindow(wid);
      if (copy?.id) newIds.push(copy.id);
    } else {
      const meta = src.meta?.[wid];
      const opener = meta?.kind ? windowOpeners.get(meta.kind) : null;
      if (opener) {
        try { opener(meta.itemId || wid, meta); newIds.push(meta.itemId || wid); } catch (_) {}
      }
    }
  }
  const group = createWindowGroup(`${src.name} (Cópia)`, newIds);
  return group;
}

export function minimizeFloatingWindow(id) {
  const win = openWins.get(id);
  if (!win) return;

  const grp = findGroupForWindow(id);
  const targets = grp
    ? grp.windowIds.map(wid => openWins.get(wid)).filter(Boolean)
    : [win];

  for (const w of targets) {
    w.minimized = true;
    if (w.el) {
      w.el.classList.add("ufw-minimizing");
      setTimeout(() => {
        if (w.minimized && w.el) {
          w.el.style.display = "none";
          w.el.classList.remove("ufw-minimizing");
        }
      }, 150);
    }
  }
  notifySubscribers();
}

export function restoreFloatingWindow(id) {
  const win = openWins.get(id);
  if (!win) return;

  const grp = findGroupForWindow(id);
  const targets = grp
    ? grp.windowIds.map(wid => openWins.get(wid)).filter(Boolean)
    : [win];

  for (const w of targets) {
    w.minimized = false;
    if (w.el) {
      w.el.style.display = "flex";
      const c = clampRect(w.x, w.y, w.width, w.height);
      w.x = c.x; w.y = c.y; w.width = c.w; w.height = c.h;
      applyWindowGeometry(w);
    }
  }
  focusFloatingWindow(id);
  notifySubscribers();
}

export function closeFloatingWindow(id) {
  const win = openWins.get(id);
  if (!win) return;
  openWins.delete(id);
  if (win.el) {
    win.el.classList.add("ufw-closing");
    setTimeout(() => { try { win.el.remove(); } catch {} }, 150);
  }
  if (win.shareScope && win.shareScope !== "private") {
    try { window.collab?.broadcastWindowState?.(null); } catch {}
  }
  if (typeof win.onClose === "function") {
    try { win.onClose(id); } catch (err) { console.error("[window-manager onClose]", err); }
  }
  notifySubscribers();
}

let sharePopEl = null;
function closeSharePopover() {
  if (sharePopEl) { sharePopEl.remove(); sharePopEl = null; }
}

function openSharePopover(win, anchorBtn) {
  if (sharePopEl && sharePopEl._winId === win.id) { closeSharePopover(); return; }
  closeSharePopover();
  const peers = Array.from(window.collab?.peers?.values?.() || []);
  const pop = document.createElement("div");
  pop.className = "glass-strong";
  pop._winId = win.id;
  pop.style.cssText = "position:fixed;z-index:4600;width:240px;padding:10px;border-radius:10px;border:1px solid var(--border-strong);display:flex;flex-direction:column;gap:7px;font-size:12px;";
  document.body.appendChild(pop);
  sharePopEl = pop;

  const rect = anchorBtn.getBoundingClientRect();
  pop.style.left = `${Math.max(10, Math.min(window.innerWidth - 252, rect.left - 180))}px`;
  pop.style.top = `${Math.min(window.innerHeight - 220, rect.bottom + 6)}px`;

  const renderPop = () => {
    pop.innerHTML = `
      <strong style="font-size:11.5px;text-transform:uppercase;color:var(--muted);">Compartilhar Janela</strong>
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input type="radio" name="ufwShare" value="private" ${win.shareScope === "private" ? "checked" : ""}> Privada (somente eu)</label>
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input type="radio" name="ufwShare" value="all" ${win.shareScope === "all" ? "checked" : ""}> Todos na Sala</label>
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input type="radio" name="ufwShare" value="selected" ${win.shareScope === "selected" ? "checked" : ""}> Membros Selecionados</label>
      ${win.shareScope === "selected" ? `
        <div style="display:flex;flex-direction:column;gap:4px;padding-left:16px;max-height:110px;overflow-y:auto;">
          ${peers.length ? peers.map(p => `
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:11.5px;">
              <input type="checkbox" data-sh-peer="${esc(p.id)}" ${(win.allowedPeers || []).includes(p.id) ? "checked" : ""}> ${esc(p.user?.name || "Colab")}
            </label>
          `).join("") : `<span style="color:var(--muted);font-size:11px;">Nenhum membro conectado na sala.</span>`}
        </div>
      ` : ""}
    `;
    const emitShare = () => {
      const btn = win.el?.querySelector(".ufw-share-btn");
      if (btn) btn.classList.toggle("active", win.shareScope !== "private");
      if (win.shareScope === "private") {
        window.collab?.broadcastWindowState?.(null);
      } else {
        window.collab?.broadcastWindowState?.({
          windowId: win.id,
          kind: win.kind,
          itemId: win.itemId || win.id,
          title: win.title,
          shareScope: win.shareScope,
          allowedPeers: win.allowedPeers || [],
          fields: typeof win.getSharedFields === "function" ? win.getSharedFields() : {}
        });
      }
    };
    pop.querySelectorAll('input[name="ufwShare"]').forEach(r => {
      r.onchange = () => { win.shareScope = r.value; emitShare(); renderPop(); };
    });
    pop.querySelectorAll("[data-sh-peer]").forEach(c => {
      c.onchange = () => {
        const pid = c.dataset.shPeer;
        win.allowedPeers = win.allowedPeers || [];
        if (c.checked && !win.allowedPeers.includes(pid)) win.allowedPeers.push(pid);
        else if (!c.checked) win.allowedPeers = win.allowedPeers.filter(x => x !== pid);
        emitShare();
      };
    });
  };
  renderPop();

  const onOutside = (e) => {
    if (!pop.contains(e.target) && e.target !== anchorBtn && !anchorBtn.contains(e.target)) {
      closeSharePopover();
      document.removeEventListener("mousedown", onOutside);
    }
  };
  setTimeout(() => document.addEventListener("mousedown", onOutside), 0);
}

function bindDragBehavior(win, headerEl) {
  headerEl.onmousedown = (e) => {
    if (e.target.closest("button, input, select, a")) return;
    e.preventDefault();
    focusFloatingWindow(win.id);

    const startMouseX = e.clientX;
    const startMouseY = e.clientY;
    const startX = win.x;
    const startY = win.y;

    // Collect snap-enabled peers in the SAME window group so they move together
    const grp = findGroupForWindow(win.id);
    const movingPeers = [];
    const movingIdSet = new Set([win.id]);

    if (grp && isGlobalSnapEnabled() && win.snapEnabled) {
      for (const wid of grp.windowIds) {
        if (wid === win.id) continue;
        const peer = openWins.get(wid);
        if (peer && !peer.minimized && peer.snapEnabled) {
          movingPeers.push({ win: peer, startX: peer.x, startY: peer.y });
          movingIdSet.add(peer.id);
        }
      }
    }

    let pendingSnapTarget = null;
    document.body.style.userSelect = "none";

    const onMove = (ev) => {
      let dx = ev.clientX - startMouseX;
      let dy = ev.clientY - startMouseY;

      let nextX = startX + dx;
      let nextY = startY + dy;

      clearAllSnapHighlights();
      pendingSnapTarget = null;

      if (isGlobalSnapEnabled() && win.snapEnabled) {
        let bestDist = SNAP_THRESHOLD + 1;
        let snapAdjX = 0;
        let snapAdjY = 0;
        let winEdgeClass = "";
        let otherEdgeClass = "";
        let hitTarget = null;

        const wL = nextX;
        const wR = nextX + win.width;
        const wT = nextY;
        const wB = nextY + win.height;

        for (const other of openWins.values()) {
          if (movingIdSet.has(other.id) || other.minimized || !other.snapEnabled) continue;
          const oL = other.x;
          const oR = other.x + other.width;
          const oT = other.y;
          const oB = other.y + other.height;

          const vOverlap = !(wB < oT - 20 || wT > oB + 20);
          const hOverlap = !(wR < oL - 20 || wL > oR + 20);

          if (vOverlap) {
            // win Left -> other Right
            const dLR = Math.abs(wL - oR);
            if (dLR <= SNAP_THRESHOLD && dLR < bestDist) {
              bestDist = dLR;
              snapAdjX = oR - wL;
              snapAdjY = Math.abs(wT - oT) <= SNAP_THRESHOLD ? (oT - wT) : 0;
              winEdgeClass = "snap-edge-left";
              otherEdgeClass = "snap-edge-right";
              hitTarget = other;
            }
            // win Right -> other Left
            const dRL = Math.abs(wR - oL);
            if (dRL <= SNAP_THRESHOLD && dRL < bestDist) {
              bestDist = dRL;
              snapAdjX = (oL - win.width) - wL;
              snapAdjY = Math.abs(wT - oT) <= SNAP_THRESHOLD ? (oT - wT) : 0;
              winEdgeClass = "snap-edge-right";
              otherEdgeClass = "snap-edge-left";
              hitTarget = other;
            }
          }

          if (hOverlap) {
            // win Top -> other Bottom
            const dTB = Math.abs(wT - oB);
            if (dTB <= SNAP_THRESHOLD && dTB < bestDist) {
              bestDist = dTB;
              snapAdjY = oB - wT;
              snapAdjX = Math.abs(wL - oL) <= SNAP_THRESHOLD ? (oL - wL) : 0;
              winEdgeClass = "snap-edge-top";
              otherEdgeClass = "snap-edge-bottom";
              hitTarget = other;
            }
            // win Bottom -> other Top
            const dBT = Math.abs(wB - oT);
            if (dBT <= SNAP_THRESHOLD && dBT < bestDist) {
              bestDist = dBT;
              snapAdjY = (oT - win.height) - wT;
              snapAdjX = Math.abs(wL - oL) <= SNAP_THRESHOLD ? (oL - wL) : 0;
              winEdgeClass = "snap-edge-bottom";
              otherEdgeClass = "snap-edge-top";
              hitTarget = other;
            }
          }
        }

        if (hitTarget) {
          dx += snapAdjX;
          dy += snapAdjY;
          nextX = startX + dx;
          nextY = startY + dy;
          win.el.classList.add(winEdgeClass);
          hitTarget.el.classList.add(otherEdgeClass);
          pendingSnapTarget = hitTarget;
        }
      }

      const clamped = clampRect(nextX, nextY, win.width, win.height);
      const actualDx = clamped.x - startX;
      const actualDy = clamped.y - startY;

      win.x = clamped.x;
      win.y = clamped.y;
      applyWindowGeometry(win);

      for (const mp of movingPeers) {
        const pc = clampRect(mp.startX + actualDx, mp.startY + actualDy, mp.win.width, mp.win.height);
        mp.win.x = pc.x;
        mp.win.y = pc.y;
        applyWindowGeometry(mp.win);
      }
    };

    const onUp = () => {
      document.body.style.userSelect = "";
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      clearAllSnapHighlights();
      if (pendingSnapTarget) {
        linkWindowsIntoGroup(win, pendingSnapTarget);
      }
    };

    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };
}

function bindResizeBehavior(win, handleEl, axis = "se") {
  handleEl.onmousedown = (e) => {
    e.preventDefault();
    e.stopPropagation();
    focusFloatingWindow(win.id);

    const startX = e.clientX;
    const startY = e.clientY;
    const startW = win.width;
    const startH = win.height;
    document.body.style.userSelect = "none";

    const onMove = (ev) => {
      const vw = Math.max(360, window.innerWidth || 1280);
      const vh = Math.max(280, window.innerHeight || 800);
      if (axis === "se" || axis === "e") {
        const maxW = Math.max(win.minWidth, vw - win.x - 8);
        win.width = Math.round(Math.max(win.minWidth, Math.min(maxW, startW + (ev.clientX - startX))));
      }
      if (axis === "se" || axis === "s") {
        const maxH = Math.max(win.minHeight, vh - win.y - 8);
        win.height = Math.round(Math.max(win.minHeight, Math.min(maxH, startH + (ev.clientY - startY))));
      }
      applyWindowGeometry(win);
    };

    const onUp = () => {
      document.body.style.userSelect = "";
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };

    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };
}

function toggleMaximizeWindow(win) {
  if (!win || !win.el) return;
  win.maximized = !win.maximized;
  win.el.classList.toggle("ufw-maximized", win.maximized);
  const maxBtn = win.el.querySelector(".ufw-max-btn");
  if (maxBtn) {
    maxBtn.innerHTML = svgIcon(win.maximized ? "minimize" : "maximize", 13);
    maxBtn.title = win.maximized ? "Restaurar tamanho da janela" : "Modo Foco (Maximizar janela)";
  }
  if (win.maximized) {
    win._restoreRect = { x: win.x, y: win.y, width: win.width, height: win.height };
    win.el.style.left = "12px";
    win.el.style.top = "12px";
    win.el.style.width = "calc(100vw - 24px)";
    win.el.style.height = "calc(100vh - 24px)";
  } else if (win._restoreRect) {
    win.x = win._restoreRect.x;
    win.y = win._restoreRect.y;
    win.width = win._restoreRect.width;
    win.height = win._restoreRect.height;
    applyWindowGeometry(win);
  }
  focusFloatingWindow(win.id);
}

/**
 * Opens (or restores & focuses) a universal floating editor/detail window.
 */
export function openFloatingWindow({
  id = "",
  kind = "item",
  itemId = "",
  title = "Janela",
  subtitle = "",
  icon = "window",
  accent = "",
  width = 580,
  height = 540,
  minWidth = 340,
  minHeight = 260,
  renderBody = null,
  getSharedFields = null,
  onClose = null
} = {}) {
  const layer = ensureLayer();
  if (!layer) return null;

  const winId = String(id || uid(`ufw-${kind}-`));

  if (openWins.has(winId)) {
    const existing = openWins.get(winId);
    existing.title = title || existing.title;
    existing.subtitle = subtitle ?? existing.subtitle;
    existing.icon = icon || existing.icon;
    existing.onClose = onClose || existing.onClose;
    existing.spec = {
      ...(existing.spec || {}),
      kind,
      itemId: itemId || existing.itemId,
      title: existing.title,
      subtitle: existing.subtitle,
      icon: existing.icon,
      accent,
      renderBody: typeof renderBody === "function" ? renderBody : existing.spec?.renderBody,
      getSharedFields: getSharedFields || existing.spec?.getSharedFields,
      onClose: onClose || existing.spec?.onClose
    };

    const titleEl = existing.el.querySelector(".ufw-title-text");
    const subEl = existing.el.querySelector(".ufw-subtitle");
    const iconEl = existing.el.querySelector(".ufw-icon");
    if (titleEl) titleEl.textContent = existing.title;
    if (subEl) {
      subEl.textContent = existing.subtitle || "";
      subEl.style.display = existing.subtitle ? "block" : "none";
    }
    if (iconEl) iconEl.innerHTML = renderWinIcon(existing.icon, existing.kind);

    if (typeof renderBody === "function") {
      existing.bodyEl.innerHTML = "";
      renderBody(existing.bodyEl, makeHandle(existing));
    }
    syncWindowMetaInGroups(existing);
    restoreFloatingWindow(winId);
    return makeHandle(existing);
  }

  const vw = Math.max(400, window.innerWidth || 1280);
  const vh = Math.max(320, window.innerHeight || 800);
  const targetW = Math.min(Number(width) || 580, vw - 24);
  const targetH = Math.min(Number(height) || 540, vh - 24);
  const offset = (cascadeStep++ % 7) * 26;
  const initX = Math.max(12, Math.round((vw - targetW) / 2) + offset - 60);
  const initY = Math.max(16, Math.round((vh - targetH) / 2) + offset - 50);
  const geom = clampRect(initX, initY, targetW, targetH);

  const el = document.createElement("div");
  el.className = "ufw-window ufw-opening glass-strong";
  setTimeout(() => el.classList.remove("ufw-opening"), 260);
  el.dataset.ufwId = winId;
  el.dataset.ufwKind = kind;
  el.style.cssText = `position:fixed;display:flex;flex-direction:column;pointer-events:auto;left:${geom.x}px;top:${geom.y}px;width:${geom.w}px;height:${geom.h}px;z-index:${++zCounter};`;
  if (accent) el.style.setProperty("--ufw-accent", accent);

  el.innerHTML = `
    <div class="ufw-header" ${accent ? `style="border-bottom-color:${esc(accent)}44;"` : ""}>
      <div class="ufw-title-wrap">
        <span class="ufw-icon">${renderWinIcon(icon, kind)}</span>
        <div class="ufw-title-stack">
          <strong class="ufw-title-text">${esc(title)}</strong>
          <small class="ufw-subtitle" style="display:${subtitle ? "block" : "none"};">${esc(subtitle || "")}</small>
        </div>
        <span class="ufw-group-badge chip" style="display:none;font-size:10px;gap:4px;"></span>
      </div>
      <div class="ufw-actions">
        <button type="button" class="icon-btn ufw-share-btn" title="Compartilhar janela na sala">${svgIcon("share", 13)}</button>
        <button type="button" class="icon-btn ufw-snap-btn" title="Snap magnético" aria-pressed="true">${svgIcon("magnet", 13)}</button>
        <button type="button" class="icon-btn ufw-max-btn" title="Modo Foco (Maximizar janela)">${svgIcon("maximize", 13)}</button>
        <button type="button" class="icon-btn ufw-min-btn" title="Minimizar para Acesso Rápido">${svgIcon("minus", 13)}</button>
        <button type="button" class="icon-btn ufw-close-btn" title="Fechar janela">${svgIcon("close", 13)}</button>
      </div>
    </div>
    <div class="ufw-body"></div>
    <div class="ufw-resize-e" title="Redimensionar largura"></div>
    <div class="ufw-resize-s" title="Redimensionar altura"></div>
    <div class="ufw-resize-se" title="Redimensionar janela"></div>
  `;

  const bodyEl = el.querySelector(".ufw-body");
  const headerEl = el.querySelector(".ufw-header");

  const win = {
    id: winId,
    kind,
    itemId: itemId || winId,
    title,
    subtitle,
    icon,
    accent,
    x: geom.x,
    y: geom.y,
    width: geom.w,
    height: geom.h,
    minWidth: Math.max(260, Number(minWidth) || 340),
    minHeight: Math.max(200, Number(minHeight) || 260),
    minimized: false,
    maximized: false,
    snapEnabled: true,
    shareScope: "private",
    allowedPeers: [],
    getSharedFields,
    el,
    bodyEl,
    onClose,
    spec: {
      kind,
      itemId: itemId || winId,
      title,
      subtitle,
      icon,
      accent,
      width: geom.w,
      height: geom.h,
      minWidth,
      minHeight,
      renderBody,
      getSharedFields,
      onClose
    }
  };

  openWins.set(winId, win);
  layer.appendChild(el);

  el.addEventListener("mousedown", () => focusFloatingWindow(winId));

  el.querySelector(".ufw-share-btn").onclick = (e) => {
    e.stopPropagation();
    openSharePopover(win, e.currentTarget);
  };

  el.querySelector(".ufw-snap-btn").onclick = (e) => {
    e.stopPropagation();
    win.snapEnabled = !win.snapEnabled;
    updateWindowHeaderControls(win);
    notifySubscribers();
  };
  el.querySelector(".ufw-max-btn").onclick = (e) => {
    e.stopPropagation();
    toggleMaximizeWindow(win);
  };
  el.querySelector(".ufw-min-btn").onclick = (e) => {
    e.stopPropagation();
    minimizeFloatingWindow(winId);
  };
  el.querySelector(".ufw-close-btn").onclick = (e) => {
    e.stopPropagation();
    closeFloatingWindow(winId);
  };

  bindDragBehavior(win, headerEl);
  bindResizeBehavior(win, el.querySelector(".ufw-resize-e"), "e");
  bindResizeBehavior(win, el.querySelector(".ufw-resize-s"), "s");
  bindResizeBehavior(win, el.querySelector(".ufw-resize-se"), "se");

  updateWindowHeaderControls(win);
  syncWindowMetaInGroups(win);

  const handle = makeHandle(win);
  if (typeof renderBody === "function") {
    renderBody(bodyEl, handle);
  }

  focusFloatingWindow(winId);
  notifySubscribers();
  return handle;
}

function makeHandle(win) {
  return {
    id: win.id,
    el: win.el,
    bodyEl: win.bodyEl,
    close: () => closeFloatingWindow(win.id),
    minimize: () => minimizeFloatingWindow(win.id),
    restore: () => restoreFloatingWindow(win.id),
    focus: () => focusFloatingWindow(win.id),
    setTitle: (nextTitle, nextSub) => {
      win.title = String(nextTitle || win.title);
      const tEl = win.el?.querySelector(".ufw-title-text");
      if (tEl) tEl.textContent = win.title;
      if (nextSub !== undefined) {
        win.subtitle = String(nextSub || "");
        const sEl = win.el?.querySelector(".ufw-subtitle");
        if (sEl) {
          sEl.textContent = win.subtitle;
          sEl.style.display = win.subtitle ? "block" : "none";
        }
      }
      syncWindowMetaInGroups(win);
      notifySubscribers();
    }
  };
}
