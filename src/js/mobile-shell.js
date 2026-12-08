/**
 * STAGE//OS — Mobile UX Shell Controller
 * - Virtual keyboard awareness via visualViewport + focus management
 * - Clean 5-slot thumb-zone bottom nav + edge-swipe slide-over drawer
 * - Mobile topbar decluttering & grouped overflow sheet
 * - Progressive collapsible filter drawers, horizontal scroll rails,
 *   and single-pane switchers for split-view modules (Chat, Notes, Files)
 */
import { store } from "./store.js";
import { svgIcon } from "./utils/icons.js";
import {
  isTextEditableTarget,
  detectKeyboardState,
  detectDrawerSwipe,
  shouldCollapseToolbar
} from "./utils/mobile-geometry.js";

let navEl = null;
let drawerBackdropEl = null;
let initialized = false;
let enhanceRaf = null;
let simulatedKb = null; // { open: boolean, height: number } for tests/debugging

const collapsedStateByModule = new Map(); // moduleId -> boolean (true = expanded)
const notesPaneMode = { view: "list" }; // "list" | "editor"
const filesDrawerState = { treeOpen: false, previewOpen: false };

const NAV_ITEMS = [
  { id: "overview", label: "Visão", icon: "grid" },
  { id: "tasks", label: "Tarefas", icon: "tasks" },
  { id: "finance", label: "Finanças", icon: "finance" },
  { id: "ai", label: "Chat", icon: "messages" },
  { id: "__menu", label: "Menu", icon: "menu" }
];

function isMobileViewport() {
  const ua = navigator.userAgent || "";
  const coarse = window.matchMedia?.("(pointer: coarse)")?.matches;
  return window.innerWidth <= 900 || (/Android|iPhone|iPad|iPod|Mobile/i.test(ua) && coarse !== false);
}

export function isMobileUi() {
  return document.documentElement.classList.contains("stage-mobile");
}

function setDrawerOpen(open) {
  const shell = document.getElementById("appShell");
  if (!shell) return;
  const next = Boolean(open);
  shell.classList.toggle("mobile-open", next);
  document.documentElement.classList.toggle("stage-drawer-open", next);
  drawerBackdropEl?.classList.toggle("open", next);
  renderNav();
}

function updateSheetAwareness() {
  if (!isMobileUi()) {
    document.documentElement.classList.remove("stage-sheet-open");
    return;
  }
  const modalOpen = Boolean(document.getElementById("modalBackdrop")?.classList.contains("open"));
  const visibleUfw = Array.from(document.querySelectorAll("#ufwLayer .ufw-window")).some(
    el => el.style.display !== "none" && !el.classList.contains("ufw-closing")
  );
  const authGateOpen = Boolean(document.getElementById("cloudAuthGate")?.classList.contains("open"));
  document.documentElement.classList.toggle("stage-sheet-open", modalOpen || visibleUfw || authGateOpen);
}

function updateViewportAndKeyboard() {
  const root = document.documentElement;
  if (!isMobileUi()) {
    root.classList.remove("stage-kb-open");
    root.style.removeProperty("--vv-height");
    root.style.removeProperty("--vv-offset-top");
    root.style.removeProperty("--kb-height");
    return;
  }

  const active = document.activeElement;
  const isInputFocused = Boolean(
    active && isTextEditableTarget({
      tagName: active.tagName,
      inputType: active.type,
      isContentEditable: active.isContentEditable
    })
  );
  const isCoarse = Boolean(window.matchMedia?.("(pointer: coarse)")?.matches);
  const vv = window.visualViewport;
  const innerH = window.innerHeight || 844;

  let kb;
  if (simulatedKb) {
    const h = simulatedKb.open ? Math.max(260, innerH - (simulatedKb.height || 300)) : innerH;
    kb = {
      keyboardOpen: Boolean(simulatedKb.open),
      keyboardHeight: simulatedKb.open ? (simulatedKb.height || 300) : 0,
      visibleHeight: h,
      offsetTop: 0
    };
  } else {
    kb = detectKeyboardState({
      innerHeight: innerH,
      visualViewportHeight: vv ? vv.height : innerH,
      visualViewportOffsetTop: vv ? vv.offsetTop : 0,
      isInputFocused,
      isCoarsePointer: isCoarse
    });
  }

  // Even on desktop emulators without visualViewport shrink, hide obstructing chrome
  // while a text field inside a chat/modal/floating window has explicit focus on narrow screens
  const focusedInComposerOrSheet = Boolean(
    isInputFocused && (
      active.closest(".ai-composer") ||
      active.closest(".modal") ||
      active.closest(".ufw-window")
    )
  );
  const effectiveKbOpen = kb.keyboardOpen || (focusedInComposerOrSheet && isCoarse);

  root.style.setProperty("--vv-height", `${kb.visibleHeight}px`);
  root.style.setProperty("--vv-offset-top", `${kb.offsetTop}px`);
  root.style.setProperty("--kb-height", `${kb.keyboardHeight}px`);
  root.classList.toggle("stage-kb-open", effectiveKbOpen);

  if (effectiveKbOpen && active && typeof active.scrollIntoView === "function") {
    requestAnimationFrame(() => {
      try {
        active.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
      } catch (_) {}
    });
  }
}

function syncMobileTopbarOverflow() {
  const menu = document.getElementById("topbarUtilitiesMenu");
  if (!menu) return;

  let mobileGroup = menu.querySelector("#mobileTopbarOverflowGroup");
  if (!isMobileUi()) {
    mobileGroup?.remove();
    return;
  }

  if (!mobileGroup) {
    mobileGroup = document.createElement("div");
    mobileGroup.id = "mobileTopbarOverflowGroup";
    mobileGroup.className = "mobile-overflow-group";
    menu.prepend(mobileGroup);
  }

  const inviteBadgeText = document.getElementById("cloudInviteBadge")?.textContent?.trim() || "";
  const inviteBadgeVisible = document.getElementById("cloudInviteBadge")?.style.display !== "none" && inviteBadgeText && inviteBadgeText !== "0";
  const accountLabel = document.getElementById("btnCloudAccountTop")?.querySelector("span")?.textContent?.trim() || "Conta & Nuvem";

  mobileGroup.innerHTML = `
    <div class="topbar-pop-section">COLABORAÇÃO & CONTA</div>
    <button type="button" class="topbar-pop-item" data-mob-proxy="btnCloudInviteTop" role="menuitem">
      ${svgIcon("share", 14)}
      <span>Compartilhar & Convites</span>
      ${inviteBadgeVisible ? `<span class="cloud-invite-badge" style="display:inline-flex;">${inviteBadgeText}</span>` : ""}
    </button>
    <button type="button" class="topbar-pop-item" data-mob-proxy="btnCloudAccountTop" role="menuitem">
      ${svgIcon("user", 14)}
      <span>${accountLabel}</span>
    </button>
    <button type="button" class="topbar-pop-item" data-mob-action="quick-access" role="menuitem">
      ${svgIcon("zap", 14)}
      <span>Acesso Rápido</span>
    </button>
    <div class="topbar-pop-sep"></div>
  `;

  mobileGroup.querySelectorAll("[data-mob-proxy]").forEach(btn => {
    btn.onclick = () => {
      menu.classList.remove("open");
      document.getElementById("btnTopUtilities")?.setAttribute("aria-expanded", "false");
      document.getElementById(btn.dataset.mobProxy)?.click();
    };
  });

  const qaBtn = mobileGroup.querySelector('[data-mob-action="quick-access"]');
  if (qaBtn) {
    qaBtn.onclick = () => {
      menu.classList.remove("open");
      document.getElementById("btnTopUtilities")?.setAttribute("aria-expanded", "false");
      if (window.collab) {
        window.collab.hubMenuOpen = !window.collab.hubMenuOpen;
        window.collab.renderHub?.();
      }
    };
  }
}

function renderNav() {
  if (!navEl) return;
  const active = store.state.activeModule;
  const drawerOpen = Boolean(document.getElementById("appShell")?.classList.contains("mobile-open"));
  const primaryIds = new Set(NAV_ITEMS.filter(i => i.id !== "__menu").map(i => i.id));
  const menuActive = drawerOpen || !primaryIds.has(active);

  navEl.innerHTML = NAV_ITEMS.map(item => {
    const isAct = item.id === "__menu" ? menuActive : (!drawerOpen && active === item.id);
    return `
      <button type="button" class="stage-mobile-nav-btn ${isAct ? "active" : ""}" data-mnav="${item.id}" aria-current="${isAct ? "page" : "false"}">
        <span class="stage-mnav-ico">${svgIcon(item.icon, 19)}</span>
        <span class="stage-mnav-lbl">${item.label}</span>
      </button>
    `;
  }).join("");

  navEl.querySelectorAll("[data-mnav]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const id = btn.dataset.mnav;
      if (id === "__menu") {
        setDrawerOpen(!document.getElementById("appShell")?.classList.contains("mobile-open"));
        return;
      }
      setDrawerOpen(false);
      if (typeof window.navigateTo === "function") window.navigateTo(id);
      renderNav();
      window.scrollTo({ top: 0, behavior: "instant" });
    };
  });
}

function countActiveFilters(container) {
  let active = 0;
  container.querySelectorAll("input[type='text'], input[type='search'], select").forEach(el => {
    if (el.tagName === "INPUT" && el.value.trim()) active++;
    if (el.tagName === "SELECT" && el.selectedIndex > 0) active++;
  });
  return active;
}

function enhanceCollapsibleToolbars(root) {
  const modId = store.state.activeModule || "default";

  // Make Overview top toolbar sleek and horizontal-scrollable on mobile
  const ovToolbar = root.querySelector(".overview-toolbar");
  if (ovToolbar && ovToolbar.dataset.mobEnhanced !== "1") {
    ovToolbar.dataset.mobEnhanced = "1";
    const actionRow = ovToolbar.children[1];
    if (actionRow) actionRow.classList.add("mob-ov-actions-rail");
    const metaRow = ovToolbar.children[0];
    if (metaRow) metaRow.classList.add("mob-ov-meta-rail");
  }

  const toolbars = Array.from(root.querySelectorAll(":scope > .toolbar, :scope > div > .toolbar, .card > .toolbar"));

  toolbars.forEach((tb, idx) => {
    if (tb.dataset.mobEnhanced === "1") return;
    if (tb.closest(".modal, .ufw-window, .ai-chat-card")) return;

    const groups = Array.from(tb.children).filter(el => el.nodeType === 1 && !el.classList.contains("mob-tb-toggle-row"));
    const controls = tb.querySelectorAll("button, input, select");
    const seg = tb.querySelector(".seg-control");
    const hasSearchOrFilter = Boolean(tb.querySelector("input, select"));

    if (!shouldCollapseToolbar({
      groupCount: groups.length,
      controlCount: controls.length,
      hasSegmentedControl: Boolean(seg),
      hasSearchOrFilter
    })) {
      return;
    }

    const key = `${modId}:${idx}`;
    const isExpanded = Boolean(collapsedStateByModule.get(key));

    tb.dataset.mobEnhanced = "1";
    tb.classList.add("mob-toolbar-collapsible");

    const drawer = document.createElement("div");
    drawer.className = `mob-tb-drawer ${isExpanded ? "open" : ""}`;

    // Keep ONLY the segmented view switcher (.seg-control) pinned above as a clean horizontal rail;
    // move all filter inputs, selects, and secondary buttons into the collapsible drawer.
    if (seg) {
      const segParent = seg.parentElement;
      const primaryWrap = document.createElement("div");
      primaryWrap.className = "mob-tb-primary";
      primaryWrap.appendChild(seg);
      tb.prepend(primaryWrap);

      groups.forEach(g => {
        if (g === seg) return;
        if (g === segParent && g.children.length === 0) {
          g.remove();
          return;
        }
        drawer.appendChild(g);
      });
    } else {
      groups.forEach(g => drawer.appendChild(g));
    }

    if (!drawer.children.length) return;

    const activeCount = countActiveFilters(drawer);
    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = `mob-tb-toggle ${isExpanded ? "open" : ""}`;
    toggleBtn.setAttribute("aria-expanded", String(isExpanded));
    toggleBtn.innerHTML = `
      <span class="mob-tb-toggle-left">
        ${svgIcon("sliders", 14)}
        <span>Filtros &amp; Ações</span>
        ${activeCount > 0 ? `<span class="mob-filter-badge">${activeCount}</span>` : ""}
      </span>
      <span class="mob-tb-caret">${svgIcon(isExpanded ? "chevron-up" : "chevron-down", 14)}</span>
    `;

    toggleBtn.onclick = () => {
      const next = !drawer.classList.contains("open");
      drawer.classList.toggle("open", next);
      toggleBtn.classList.toggle("open", next);
      toggleBtn.setAttribute("aria-expanded", String(next));
      const caret = toggleBtn.querySelector(".mob-tb-caret");
      if (caret) caret.innerHTML = svgIcon(next ? "chevron-up" : "chevron-down", 14);
      collapsedStateByModule.set(key, next);
    };

    tb.appendChild(toggleBtn);
    tb.appendChild(drawer);
  });
}

function enhanceChatMobile(root) {
  const layout = root.querySelector("#aiHubLayout");
  if (!layout || layout.dataset.mobEnhanced === "1") return;
  layout.dataset.mobEnhanced = "1";

  const sidebar = layout.querySelector("#aiSidebar");
  const mainPanel = layout.querySelector("#aiMainPanel");
  if (!sidebar || !mainPanel) return;

  // Backdrop for mobile rooms drawer
  const backdrop = document.createElement("div");
  backdrop.className = "mob-subdrawer-backdrop";
  layout.appendChild(backdrop);

  const setRoomsOpen = (open) => {
    layout.classList.toggle("mob-rooms-open", open);
    backdrop.classList.toggle("open", open);
  };

  backdrop.onclick = () => setRoomsOpen(false);

  // Close drawer when user selects any room/bot/channel inside sidebar
  sidebar.addEventListener("click", (e) => {
    if (e.target.closest("[data-room-id], [data-bot-id], [data-dm-id], .chat-room-item, .ai-room-row")) {
      setRoomsOpen(false);
    }
  });

  // Add compact header bar controls at top of mainPanel
  const headerRow = mainPanel.firstElementChild;
  if (headerRow && !headerRow.querySelector("#mobChatRoomsBtn")) {
    const titleBlock = headerRow.firstElementChild;
    const actionsBlock = headerRow.children[1];

    const roomsBtn = document.createElement("button");
    roomsBtn.type = "button";
    roomsBtn.id = "mobChatRoomsBtn";
    roomsBtn.className = "icon-btn mob-chat-rooms-btn";
    roomsBtn.title = "Conversas, Grupos e Bots";
    roomsBtn.setAttribute("aria-label", "Abrir lista de conversas");
    roomsBtn.innerHTML = svgIcon("messages", 16);
    roomsBtn.onclick = (e) => {
      e.stopPropagation();
      setRoomsOpen(!layout.classList.contains("mob-rooms-open"));
    };

    if (titleBlock) {
      titleBlock.classList.add("mob-chat-title-wrap");
      titleBlock.prepend(roomsBtn);
    }

    if (actionsBlock) {
      actionsBlock.classList.add("mob-chat-tools-drawer");
      const toolsBtn = document.createElement("button");
      toolsBtn.type = "button";
      toolsBtn.className = "icon-btn mob-chat-tools-toggle";
      toolsBtn.title = "Busca e ferramentas do chat";
      toolsBtn.setAttribute("aria-label", "Ferramentas do chat");
      toolsBtn.innerHTML = svgIcon("sliders", 15);
      toolsBtn.onclick = () => {
        const open = actionsBlock.classList.toggle("open");
        toolsBtn.classList.toggle("active", open);
      };
      headerRow.classList.add("mob-chat-header");
      headerRow.insertBefore(toolsBtn, actionsBlock);
    }
  }
}

function enhanceNotesMobile(root) {
  const ws = root.querySelector(".notes-workspace");
  if (!ws || ws.dataset.mobEnhanced === "1") return;
  ws.dataset.mobEnhanced = "1";

  const listPane = ws.querySelector(".notes-list-pane");
  const editorPane = ws.querySelector(".notes-editor-pane");
  if (!listPane || !editorPane) return;

  const switcher = document.createElement("div");
  switcher.className = "mob-pane-switcher";
  switcher.innerHTML = `
    <button type="button" class="mob-pane-btn" data-notes-pane="list">${svgIcon("notes", 14)} Notas</button>
    <button type="button" class="mob-pane-btn" data-notes-pane="editor">${svgIcon("edit", 14)} Editor</button>
  `;
  ws.prepend(switcher);

  const applyPane = (mode) => {
    notesPaneMode.view = mode;
    ws.dataset.mobPane = mode;
    switcher.querySelectorAll("[data-notes-pane]").forEach(b => {
      b.classList.toggle("active", b.dataset.notesPane === mode);
    });
  };

  switcher.querySelectorAll("[data-notes-pane]").forEach(btn => {
    btn.onclick = () => applyPane(btn.dataset.notesPane);
  });

  listPane.addEventListener("click", (e) => {
    if (e.target.closest("[data-nid], .note-list-item, .version-item")) {
      applyPane("editor");
    }
  });

  applyPane(notesPaneMode.view || "list");
}

function enhanceFilesMobile(root) {
  const shell = root.querySelector(".files-shell");
  if (!shell || shell.dataset.mobEnhanced === "1") return;
  shell.dataset.mobEnhanced = "1";

  const mainGrid = shell.querySelector(".files-main");
  if (!mainGrid) return;

  const treePane = mainGrid.querySelector("#filesTreePane, .files-tree-pane");
  const previewPane = mainGrid.querySelector("#filesPreviewPane");

  if (treePane || previewPane) {
    const bar = document.createElement("div");
    bar.className = "mob-pane-switcher";
    bar.innerHTML = `
      ${treePane ? `<button type="button" class="mob-pane-btn ${filesDrawerState.treeOpen ? "active" : ""}" data-files-toggle="tree">${svgIcon("folder", 14)} Pastas</button>` : ""}
      <button type="button" class="mob-pane-btn ${!filesDrawerState.treeOpen && !filesDrawerState.previewOpen ? "active" : ""}" data-files-toggle="list">${svgIcon("files", 14)} Arquivos</button>
      ${previewPane ? `<button type="button" class="mob-pane-btn ${filesDrawerState.previewOpen ? "active" : ""}" data-files-toggle="preview">${svgIcon("eye", 14)} Detalhes</button>` : ""}
    `;
    shell.insertBefore(bar, mainGrid);

    const applyFilesPane = (view) => {
      filesDrawerState.treeOpen = view === "tree";
      filesDrawerState.previewOpen = view === "preview";
      shell.dataset.mobFilesPane = view;
      bar.querySelectorAll("[data-files-toggle]").forEach(b => {
        b.classList.toggle("active", b.dataset.filesToggle === view);
      });
    };

    bar.querySelectorAll("[data-files-toggle]").forEach(b => {
      b.onclick = () => applyFilesPane(b.dataset.filesToggle);
    });

    const initial = previewPane && filesDrawerState.previewOpen
      ? "preview"
      : (treePane && filesDrawerState.treeOpen ? "tree" : "list");
    applyFilesPane(initial);
  }
}

function scrollActiveTabsIntoView(root) {
  root.querySelectorAll(".seg-control, .settings-tab-bar").forEach(rail => {
    const active = rail.querySelector(".active");
    if (active && typeof active.scrollIntoView === "function") {
      try {
        active.scrollIntoView({ inline: "center", block: "nearest", behavior: "instant" });
      } catch (_) {}
    }
  });
}

function enhanceMobileModuleLayout() {
  if (!isMobileUi()) return;
  const root = document.getElementById("moduleRoot");
  if (!root) return;

  enhanceCollapsibleToolbars(root);
  enhanceChatMobile(root);
  enhanceNotesMobile(root);
  enhanceFilesMobile(root);
  scrollActiveTabsIntoView(root);
  syncMobileTopbarOverflow();
  updateSheetAwareness();
}

function scheduleEnhance() {
  if (enhanceRaf) cancelAnimationFrame(enhanceRaf);
  enhanceRaf = requestAnimationFrame(() => {
    enhanceRaf = null;
    enhanceMobileModuleLayout();
  });
}

function applyMode() {
  const on = isMobileViewport();
  const prev = document.documentElement.classList.contains("stage-mobile");
  document.documentElement.classList.toggle("stage-mobile", on);
  document.body.classList.toggle("stage-mobile-body", on);
  navEl?.classList.toggle("visible", on);

  if (!on) {
    setDrawerOpen(false);
    document.documentElement.classList.remove("stage-kb-open", "stage-sheet-open");
  }

  updateViewportAndKeyboard();
  syncMobileTopbarOverflow();
  updateSheetAwareness();

  if (prev !== on) {
    try { window.collab?.renderHub?.(); } catch (_) {}
    if (on) scheduleEnhance();
  }
  return on;
}

function bindSwipeGestures() {
  let startX = 0;
  let startY = 0;
  let tracking = false;

  document.addEventListener("touchstart", (e) => {
    if (!isMobileUi() || e.touches.length !== 1) return;
    if (document.documentElement.classList.contains("stage-sheet-open")) return;
    const t = e.touches[0];
    startX = t.clientX;
    startY = t.clientY;
    const drawerOpen = Boolean(document.getElementById("appShell")?.classList.contains("mobile-open"));
    tracking = drawerOpen || startX <= 28;
  }, { passive: true });

  document.addEventListener("touchend", (e) => {
    if (!tracking || !isMobileUi() || !e.changedTouches?.length) return;
    tracking = false;
    const t = e.changedTouches[0];
    const drawerOpen = Boolean(document.getElementById("appShell")?.classList.contains("mobile-open"));
    const gesture = detectDrawerSwipe({
      startX,
      startY,
      endX: t.clientX,
      endY: t.clientY,
      isDrawerOpen: drawerOpen
    });
    if (gesture === "open") setDrawerOpen(true);
    else if (gesture === "close") setDrawerOpen(false);
  }, { passive: true });
}

export function initMobileShell() {
  if (initialized) return;
  initialized = true;

  // Dedicated smooth backdrop for slide-over sidebar drawer (inside #appShell so #sidebar sits above it)
  drawerBackdropEl = document.createElement("div");
  drawerBackdropEl.id = "stageMobileDrawerBackdrop";
  drawerBackdropEl.className = "stage-mobile-drawer-backdrop";
  drawerBackdropEl.setAttribute("aria-hidden", "true");
  drawerBackdropEl.onclick = () => setDrawerOpen(false);
  (document.getElementById("appShell") || document.body).appendChild(drawerBackdropEl);

  navEl = document.createElement("nav");
  navEl.className = "stage-mobile-nav";
  navEl.setAttribute("aria-label", "Navegação principal");
  document.body.appendChild(navEl);

  applyMode();
  renderNav();
  scheduleEnhance();
  bindSwipeGestures();

  // Viewport + Virtual Keyboard listeners
  window.addEventListener("resize", () => applyMode());
  window.addEventListener("orientationchange", () => setTimeout(applyMode, 140));
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", updateViewportAndKeyboard);
    window.visualViewport.addEventListener("scroll", updateViewportAndKeyboard);
  }
  document.addEventListener("focusin", () => setTimeout(updateViewportAndKeyboard, 60));
  document.addEventListener("focusout", () => setTimeout(updateViewportAndKeyboard, 120));

  // Keep drawer close button synced
  document.getElementById("btnCloseSidebar")?.addEventListener("click", () => setDrawerOpen(false));
  document.getElementById("btnToggleSidebar")?.addEventListener("click", () => {
    if (!isMobileUi()) return;
    setTimeout(() => {
      const open = Boolean(document.getElementById("appShell")?.classList.contains("mobile-open"));
      document.documentElement.classList.toggle("stage-drawer-open", open);
      drawerBackdropEl?.classList.toggle("open", open);
      renderNav();
    }, 0);
  });

  // Close drawer when tapping any nav item inside sidebar
  document.getElementById("sidebar")?.addEventListener("click", (e) => {
    if (!isMobileUi()) return;
    if (e.target.closest(".nav-item, .sidebar-fav-item")) {
      setDrawerOpen(false);
    }
  });

  // Re-sync bottom nav & module layout on store updates
  store.subscribe(() => {
    if (isMobileUi()) {
      renderNav();
      scheduleEnhance();
    }
  });

  // Observe moduleRoot renders for progressive mobile layout enhancements
  const moduleRoot = document.getElementById("moduleRoot");
  if (moduleRoot && typeof MutationObserver !== "undefined") {
    const mo = new MutationObserver(() => {
      if (isMobileUi()) scheduleEnhance();
    });
    mo.observe(moduleRoot, { childList: true });
  }

  // Observe modal & floating window layer to hide bottom chrome when sheets are open
  const modalBackdrop = document.getElementById("modalBackdrop");
  if (modalBackdrop && typeof MutationObserver !== "undefined") {
    const mObs = new MutationObserver(updateSheetAwareness);
    mObs.observe(modalBackdrop, { attributes: true, attributeFilter: ["class"] });
  }
  const observeUfw = () => {
    const ufw = document.getElementById("ufwLayer");
    if (ufw && !ufw._mobObserved && typeof MutationObserver !== "undefined") {
      ufw._mobObserved = true;
      const uObs = new MutationObserver(updateSheetAwareness);
      uObs.observe(ufw, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"] });
    }
  };
  observeUfw();
  const bodyObs = new MutationObserver(observeUfw);
  bodyObs.observe(document.body, { childList: true });

  // Expose controlled API for runtime diagnostics & keyboard verification
  window.__stageMobile = {
    isMobile: isMobileUi,
    setDrawerOpen,
    refresh: () => { applyMode(); scheduleEnhance(); },
    setSimulatedKeyboard(open, height = 310) {
      simulatedKb = open ? { open: true, height } : null;
      updateViewportAndKeyboard();
    }
  };
}
