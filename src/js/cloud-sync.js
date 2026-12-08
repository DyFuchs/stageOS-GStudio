/**
 * STAGE//OS — Cloud Authentication, Multi-Project Invites & Real-Time Firestore Collaboration
 * Bridges Firebase Auth (Google Sign-In) + Firestore (/users/{uid}/projects, /sharedProjects,
 * /projectInvites, /sharedProjects/{id}/presence) with the STAGE//OS store & CollabEngine.
 */
import { store } from "./store.js";
import { collab } from "./collab.js";
import { esc } from "./utils/helpers.js";
import { svgIcon } from "./utils/icons.js";
import {
  shouldEmitPresence,
  computeOtherPeerCount,
  buildPresenceWsUrl
} from "./utils/presence-gate.js";
import {
  detectRevisionConflict,
  mergeSharedProjects
} from "./utils/cloud-merge.js";
import {
  hybridStorage,
  assessFirestorePayloadSize
} from "./utils/storage-engine.js";
import { pwaManager } from "./utils/pwa-manager.js";
import {
  onAuthChange,
  signInWithGoogle,
  signOutUser,
  loadUserWorkspace,
  syncUserWorkspace,
  loadSharedProjectsForUser,
  createProjectInvite,
  getProjectInvite,
  listOutgoingInvites,
  listIncomingInvites,
  acceptProjectInvite,
  revokeProjectInvite,
  listSharedProjectMembers,
  updateSharedProjectMemberRole,
  removeSharedProjectMember,
  leaveSharedProject,
  saveSharedProject,
  subscribeSharedProject,
  getFirebaseProjectInfo
} from "./utils/firebase-sdk.min.js";

const SYNC_DEBOUNCE_MS = 1400;
const CURSOR_WS_THROTTLE_MS = 60;
const FOCUS_WS_THROTTLE_MS = 40;
const WS_RECONNECT_BASE_MS = 1500;
const WS_RECONNECT_MAX_MS = 15000;
const GUEST_DISMISS_KEY = "stageos_cloud_guest_mode";

function extractInviteCode(input) {
  const raw = String(input || "").trim();
  if (!raw) return "";
  try {
    if (raw.includes("invite=")) {
      const u = new URL(raw, window.location.origin);
      const code = u.searchParams.get("invite");
      if (code) return code.trim();
    }
  } catch (_) {}
  const m = raw.match(/inv-[a-zA-Z0-9_-]+/);
  return m ? m[0] : raw.replace(/[^a-zA-Z0-9_-]/g, "");
}

class CloudSyncController {
  constructor() {
    this.ui = null;
    this.renderShell = null;
    this.user = null;
    this.authReady = false;
    this.syncStatus = "idle"; // idle | loading | syncing | saved | error
    this.lastSyncAt = null;
    this.lastError = "";
    this.knownProjectHashes = new Map();
    this.knownSharedHashes = new Map();
    this.sharedProjectIds = new Set();
    this.incomingInvites = [];
    this.pendingUrlInviteId = "";
    this.lastProfileHash = "";
    this._hydrating = false;
    this._debounceTimer = null;
    this._syncInFlight = false;
    this._syncQueued = false;
    this._dirtyProjectIds = new Set();
    this._warnedPayloadProjects = new Set();
    this._conflictModalOpen = false;
    this._unsubAuth = null;
    this._unsubStore = null;

    // Active real-time shared project (Firestore doc) + live ephemeral presence (WebSocket relay, 0 Firestore quota)
    this._liveProjectId = "";
    this._unsubSharedProject = null;
    this._presenceWs = null;
    this._presenceJoinedProjectId = "";
    this._presencePeerMap = new Map();
    this._otherPeerCount = 0;
    this._presenceReconnectTimer = null;
    this._presenceReconnectAttempt = 0;
    this._presenceThrottleTimer = null;
    this._presenceDraft = {
      activeModule: "overview",
      cursorX: -1,
      cursorY: -1,
      targetId: "",
      selectionText: "",
      windowState: null,
      callHere: null
    };
  }

  init({ ui, renderShell }) {
    this.ui = ui;
    this.renderShell = renderShell;
    this.bindAuthGateDom();
    this.renderAccountIndicators();

    // Capture ?invite=<id> from URL immediately
    try {
      const params = new URLSearchParams(window.location.search || "");
      const inv = params.get("invite");
      if (inv) this.pendingUrlInviteId = extractInviteCode(inv);
    } catch (_) {}

    window.addEventListener("beforeunload", () => {
      if (this._presenceWs && this._presenceWs.readyState === 1) {
        try {
          this._presenceWs.send(JSON.stringify({ type: "cloud-presence-leave" }));
          this._presenceWs.close();
        } catch (_) {}
      }
    });

    // Watch store changes: debounce cloud sync + switch live shared channel when activeProjectId changes
    this._unsubStore = store.subscribe(() => {
      if (this._hydrating || !this.user) return;
      this.ensureActiveProjectRealtime();
      this.scheduleSync();
    });

    this._unsubAuth = onAuthChange(async (fbUser) => {
      this.authReady = true;
      if (fbUser) {
        sessionStorage.removeItem(GUEST_DISMISS_KEY);
        await this.handleSignedIn(fbUser);
      } else {
        this.handleSignedOut();
      }
    });
  }

  isSignedIn() {
    return Boolean(this.user);
  }

  getAuthGateEl() {
    return document.getElementById("cloudAuthGate");
  }

  showAuthGate(errorMsg = "") {
    const gate = this.getAuthGateEl();
    if (!gate) return;
    const errEl = gate.querySelector("#cloudAuthError");
    if (errEl) {
      if (errorMsg) {
        errEl.textContent = errorMsg;
        errEl.style.display = "block";
      } else {
        errEl.textContent = "";
        errEl.style.display = "none";
      }
    }
    gate.classList.add("open");
    gate.setAttribute("aria-hidden", "false");
  }

  hideAuthGate() {
    const gate = this.getAuthGateEl();
    if (!gate) return;
    gate.classList.remove("open");
    gate.setAttribute("aria-hidden", "true");
  }

  bindAuthGateDom() {
    const gate = this.getAuthGateEl();
    if (!gate || gate.dataset.bound === "1") return;
    gate.dataset.bound = "1";

    const btnGoogle = gate.querySelector("#btnGoogleSignIn");
    const btnGuest = gate.querySelector("#btnContinueGuest");

    if (btnGoogle) btnGoogle.onclick = () => this.triggerGoogleSignIn(btnGoogle);
    if (btnGuest) {
      btnGuest.onclick = () => {
        sessionStorage.setItem(GUEST_DISMISS_KEY, "1");
        this.hideAuthGate();
        this.renderAccountIndicators();
        this.ui?.toast("Modo local ativo. Entre com Google a qualquer momento para salvar e colaborar na nuvem.");
      };
    }

    const topBtn = document.getElementById("btnCloudAccountTop");
    if (topBtn) topBtn.onclick = () => this.openAccountModal();
  }

  formatAuthError(err) {
    const code = err?.code || "";
    const msg = err?.message || String(err || "");
    if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
      return "Login cancelado. Clique novamente em Entrar com Google quando estiver pronto.";
    }
    if (code === "auth/popup-blocked") {
      return "O navegador bloqueou o popup de login. Permita popups para este site e tente novamente.";
    }
    if (code === "auth/unauthorized-domain") {
      return "Domínio ainda não autorizado no Firebase Auth. Verifique as configurações de domínios autorizados.";
    }
    if (msg.includes("Quota exceeded")) {
      const info = getFirebaseProjectInfo();
      return `Cota gratuita diária do Firestore atingida (redefine à meia-noite PT). Console: https://console.firebase.google.com/project/${info.projectId}/firestore/databases/${info.databaseId}/data?openUpgradeDialog=true`;
    }
    return `Erro na nuvem: ${msg}`;
  }

  async triggerGoogleSignIn(triggerBtn = null) {
    const errEl = document.getElementById("cloudAuthError");
    if (errEl) errEl.style.display = "none";
    const originalHtml = triggerBtn ? triggerBtn.innerHTML : "";
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = "Conectando ao Google...";
    }
    try {
      await signInWithGoogle();
    } catch (err) {
      const friendly = this.formatAuthError(err);
      if (errEl) {
        errEl.textContent = friendly;
        errEl.style.display = "block";
      }
      this.ui?.toast(friendly);
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.innerHTML = originalHtml;
      }
    }
  }

  async handleSignedIn(fbUser) {
    const previousGuestProjects =
      !this.user && Array.isArray(store.state.projects) && store.state.projects.length
        ? structuredClone(store.state.projects)
        : [];

    this.user = fbUser;
    this.syncStatus = "loading";
    this.lastError = "";
    this.hideAuthGate();
    this.renderAccountIndicators();

    const uid = fbUser.uid;
    store.userId = uid;
    store.isGuestWindow = false;
    store.storage = localStorage;
    store.storageKey = `stageos_db_v8::cloud::${uid}`;

    try {
      const [loaded, sharedLoaded] = await Promise.all([
        loadUserWorkspace(fbUser, store.state),
        loadSharedProjectsForUser(fbUser).catch(() => ({ refs: [], projects: [] }))
      ]);

      this.knownProjectHashes = loaded.knownProjectHashes;
      this.lastProfileHash = loaded.profileHash;
      this.sharedProjectIds.clear();

      // Merge owned projects + shared projects (preferring live shared copy when project is shared)
      const byId = new Map();
      for (const p of loaded.projects || []) {
        byId.set(p.id, p);
      }
      for (const sp of sharedLoaded.projects || []) {
        this.sharedProjectIds.add(sp.id);
        const existing = byId.get(sp.id);
        if (existing) {
          // Owned project that is also shared: use whichever has higher rev, preserving _shared flag
          const chosen = (Number(sp.rev) || 0) >= (Number(existing.rev) || 0) ? sp : existing;
          chosen._shared = true;
          chosen._sharedRole = sp._sharedRole || "owner";
          byId.set(sp.id, chosen);
        } else {
          byId.set(sp.id, sp);
        }
      }

      const mergedProjects = Array.from(byId.values());

      this._hydrating = true;
      try {
        const s = loaded.profile?.settings || {};
        store.state.user = {
          ...(store.state.user || {}),
          userId: uid,
          name: loaded.profile?.displayName || fbUser.displayName || fbUser.email?.split("@")[0] || "Produtor",
          email: fbUser.email || loaded.profile?.email || "",
          color: loaded.profile?.color || store.state.user?.color || "#00f0b5",
          avatar: fbUser.photoURL || loaded.profile?.photoURL || "",
          loggedIn: true
        };
        store.session.userId = uid;
        store.session.name = store.state.user.name;
        store.session.email = store.state.user.email;
        store.session.color = store.state.user.color;
        store.session.avatar = store.state.user.avatar;
        store.session.loggedIn = true;

        if (s && typeof s === "object") {
          if (s.theme) store.state.settings.theme = s.theme;
          if (s.colorPreset) store.state.settings.colorPreset = s.colorPreset;
          if (s.fontSize) store.state.settings.fontSize = s.fontSize;
          if (s.zoom) store.state.settings.zoom = s.zoom;
          if (s.sidebarWidth) store.state.settings.sidebarWidth = s.sidebarWidth;
          if (s.density) store.state.settings.density = s.density;
          if (s.activeLayoutProfile) store.state.activeLayoutProfile = s.activeLayoutProfile;
          if (typeof s.soundEnabled === "boolean") store.state.settings.soundEnabled = s.soundEnabled;
          if (s.overviewLayout && typeof s.overviewLayout === "object" && Object.keys(s.overviewLayout).length) {
            store.state.overviewLayout = { ...store.state.overviewLayout, ...s.overviewLayout };
          }
          if (s.cardsConfig && typeof s.cardsConfig === "object" && Object.keys(s.cardsConfig).length) {
            store.state.cardsConfig = { ...store.state.cardsConfig, ...s.cardsConfig };
          }
          if (Array.isArray(s.kanbanPresets) && s.kanbanPresets.length) {
            store.state.kanbanPresets = s.kanbanPresets;
          }
          store.state.onboardingDone = true;
        }

        store.state.projects = mergedProjects;
        const preferredActive = loaded.profile?.activeProjectId || "";
        if (preferredActive && store.state.projects.some((p) => p.id === preferredActive)) {
          store.state.activeProjectId = preferredActive;
        } else {
          store.state.activeProjectId = store.state.projects[0]?.id || null;
        }

        store.migrateLegacyFileFolders();
        this.ui?.applySettings?.();
        store.save(false, true);
      } finally {
        this._hydrating = false;
      }

      this.syncStatus = "saved";
      this.lastSyncAt = Date.now();
      this.renderShell?.();
      this.renderAccountIndicators();
      this.ensureActiveProjectRealtime();

      // Load pending incoming email invites
      void this.refreshIncomingInvites();

      // Auto-prompt URL invite if present (?invite=inv-...)
      if (this.pendingUrlInviteId) {
        const code = this.pendingUrlInviteId;
        this.pendingUrlInviteId = "";
        try {
          const cleanUrl = new URL(window.location.href);
          cleanUrl.searchParams.delete("invite");
          window.history.replaceState({}, "", cleanUrl.toString());
        } catch (_) {}
        void this.promptAcceptInviteById(code);
      }

      const count = store.state.projects.length;
      if (count === 0 && previousGuestProjects.length > 0) {
        this.ui?.toastClickable(
          `Conectado como ${store.state.user.name}. Deseja salvar ${previousGuestProjects.length} projeto(s) local(is) na sua conta?`,
          () => {
            store.state.projects = previousGuestProjects;
            store.state.activeProjectId = previousGuestProjects[0]?.id || null;
            store.save(false, false);
            this.flushSync(true);
          },
          "Importar para nuvem"
        );
      } else {
        this.ui?.toast(`Bem-vindo(a), ${store.state.user.name}! ${count} projeto(s) sincronizado(s).`);
      }
    } catch (err) {
      this.syncStatus = "error";
      this.lastError = this.formatAuthError(err);
      this.renderAccountIndicators();
      this.ui?.toast(this.lastError);
    }
  }

  handleSignedOut() {
    clearTimeout(this._debounceTimer);
    this.teardownActiveProjectRealtime();
    const wasSignedIn = Boolean(this.user);
    this.user = null;
    this.syncStatus = "idle";
    this.lastSyncAt = null;
    this.knownProjectHashes.clear();
    this.knownSharedHashes.clear();
    this.sharedProjectIds.clear();
    this.incomingInvites = [];
    this.lastProfileHash = "";

    if (wasSignedIn) {
      this._hydrating = true;
      try {
        store.logoutAccount();
      } finally {
        this._hydrating = false;
      }
      this.renderShell?.();
    }

    this.renderAccountIndicators();
    this.updateInviteBadge();

    const params = new URLSearchParams(window.location.search || "");
    const autoStart = params.get("autostart") === "1";
    const guestDismissed = sessionStorage.getItem(GUEST_DISMISS_KEY) === "1";
    if (!autoStart && !guestDismissed) {
      this.showAuthGate();
    }
  }

  // ==================== REAL-TIME SHARED PROJECT & PRESENCE ====================

  ensureActiveProjectRealtime() {
    if (!this.user) {
      this.teardownActiveProjectRealtime();
      return;
    }
    const proj = store.getActiveProject();
    const isShared = Boolean(proj && (proj._shared || this.sharedProjectIds.has(proj.id)));

    if (!isShared) {
      this.teardownActiveProjectRealtime();
      return;
    }

    if (this._liveProjectId === proj.id) return;
    this.teardownActiveProjectRealtime();

    const pid = proj.id;
    this._liveProjectId = pid;

    // 1) Attach Cloud Transport into CollabEngine (enables cursors, highlights, selections, windows, call-here)
    collab.attachCloudTransport({
      projectId: pid,
      projectName: proj.name,
      emitter: (evt) => this.handleLocalPresenceEvent(evt)
    });

    // 2) Subscribe to live SharedProject updates from collaborators
    this._unsubSharedProject = subscribeSharedProject(
      pid,
      (hydrated, raw) => {
        if (!this.user || this._liveProjectId !== pid) return;
        const idx = store.state.projects.findIndex((p) => p.id === pid);
        if (idx === -1) return;
        const local = store.state.projects[idx];
        const remoteRev = Number(hydrated.rev) || 0;
        const localRev = Number(local.rev) || 0;
        // Skip echo of our own identical revision
        if (raw.updatedBy === this.user.uid && remoteRev <= localRev) return;

        hydrated._shared = true;
        hydrated._sharedRole = local._sharedRole || (hydrated.ownerId === this.user.uid ? "owner" : "editor");

        const conflictCheck = detectRevisionConflict({
          localRev,
          remoteRev,
          hasLocalPendingChanges: this._dirtyProjectIds.has(pid)
        });

        if (conflictCheck.conflict) {
          const mergedRes = mergeSharedProjects(local, hydrated);
          if (mergedRes.autoMerged) {
            this._hydrating = true;
            try {
              store.state.projects[idx] = mergedRes.project;
              store.save(false, true);
            } finally {
              this._hydrating = false;
            }
            this.ui?.toast?.("Alterações simultâneas mescladas automaticamente sem conflitos.");
            this.renderShell?.();
            return;
          }
          // Real same-item conflict: save safety snapshot & let user choose resolution
          void store.createSnapshot("Backup automático pré-conflito", "auto", local);
          this.openConflictResolutionModal({
            projectIndex: idx,
            localProject: local,
            remoteProject: hydrated,
            mergedResult: mergedRes
          });
          return;
        }

        this._hydrating = true;
        try {
          store.state.projects[idx] = hydrated;
          store.save(false, true);
        } finally {
          this._hydrating = false;
        }
        this.renderShell?.();
      },
      (err) => {
        console.warn("[CloudSync] Shared project subscription warning:", err);
      }
    );

    // 3) Connect to zero-Firestore-quota WebSocket presence relay (idle-gated when alone)
    this._presenceDraft.activeModule = store.state.activeModule || "overview";
    this.connectPresenceWs(pid);
  }

  connectPresenceWs(pid) {
    clearTimeout(this._presenceReconnectTimer);
    this._presenceReconnectTimer = null;

    if (this._presenceWs) {
      const prev = this._presenceWs;
      this._presenceWs = null;
      try { prev.close(); } catch (_) {}
    }

    if (!this.user || this._liveProjectId !== pid) return;

    const wsUrl = buildPresenceWsUrl({
      protocol: window.location.protocol,
      host: window.location.host
    });
    if (!wsUrl) return;

    let ws;
    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      console.warn("[CloudSync Presence] WebSocket init error:", err);
      return;
    }

    this._presenceWs = ws;

    ws.addEventListener("open", async () => {
      if (this._presenceWs !== ws || this._liveProjectId !== pid || !this.user) {
        try { ws.close(); } catch (_) {}
        return;
      }
      this._presenceReconnectAttempt = 0;
      try {
        const idToken = await this.user.getIdToken();
        if (this._presenceWs !== ws || this._liveProjectId !== pid || ws.readyState !== 1) return;
        ws.send(JSON.stringify({
          type: "cloud-presence-join",
          projectId: pid,
          sessionId: store.session.sessionId,
          idToken,
          profile: this._buildPresenceProfile()
        }));
      } catch (err) {
        console.warn("[CloudSync Presence] Token fetch error:", err);
      }
    });

    ws.addEventListener("message", (ev) => {
      if (this._presenceWs !== ws) return;
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch (_) {
        return;
      }
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "cloud-presence-joined" || msg.type === "cloud-presence-peers") {
        if (msg.projectId !== this._liveProjectId) return;
        if (msg.type === "cloud-presence-joined") {
          this._presenceJoinedProjectId = pid;
        }
        const peers = Array.isArray(msg.peers) ? msg.peers : [];
        this._presencePeerMap.clear();
        for (const entry of peers) {
          if (entry && entry.sessionId) {
            this._presencePeerMap.set(entry.sessionId, entry);
          }
        }
        const nextOther = computeOtherPeerCount(peers, store.session.sessionId);
        const wokeUp = this._otherPeerCount === 0 && nextOther > 0;
        this._otherPeerCount = nextOther;
        collab.applyCloudPresenceSnapshot(Array.from(this._presencePeerMap.values()));

        // A second collaborator just joined: push our current module/highlight/window immediately
        if (wokeUp) {
          this.pushPresenceNow("sync");
        }
        return;
      }

      if (msg.type === "cloud-presence-delta") {
        if (msg.projectId !== this._liveProjectId || !msg.entry?.sessionId) return;
        this._presencePeerMap.set(msg.entry.sessionId, msg.entry);
        collab.applyCloudPresenceSnapshot(Array.from(this._presencePeerMap.values()));
        return;
      }

      if (msg.type === "cloud-presence-error") {
        console.warn("[CloudSync Presence]", msg.reason || "Erro na presença em tempo real.");
      }
    });

    ws.addEventListener("close", () => {
      if (this._presenceWs !== ws) return;
      this._presenceWs = null;
      this._presenceJoinedProjectId = "";
      this._presencePeerMap.clear();
      this._otherPeerCount = 0;
      collab.applyCloudPresenceSnapshot([]);

      if (this.user && this._liveProjectId === pid) {
        const delay = Math.min(
          WS_RECONNECT_MAX_MS,
          WS_RECONNECT_BASE_MS * Math.pow(2, this._presenceReconnectAttempt++)
        );
        this._presenceReconnectTimer = setTimeout(() => {
          this._presenceReconnectTimer = null;
          if (this.user && this._liveProjectId === pid) {
            this.connectPresenceWs(pid);
          }
        }, delay);
      }
    });

    ws.addEventListener("error", () => {
      // Handled by close + exponential backoff reconnect
    });
  }

  teardownActiveProjectRealtime() {
    clearTimeout(this._presenceReconnectTimer);
    clearTimeout(this._presenceThrottleTimer);
    this._presenceReconnectTimer = null;
    this._presenceThrottleTimer = null;
    this._presenceReconnectAttempt = 0;

    if (this._presenceWs) {
      const ws = this._presenceWs;
      this._presenceWs = null;
      try {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: "cloud-presence-leave" }));
        }
        ws.close();
      } catch (_) {}
    }

    this._liveProjectId = "";
    this._presenceJoinedProjectId = "";
    this._presencePeerMap.clear();
    this._otherPeerCount = 0;

    try { this._unsubSharedProject?.(); } catch (_) {}
    this._unsubSharedProject = null;
    collab.detachCloudTransport();
  }

  _buildPresenceProfile() {
    return {
      displayName: store.state.user?.name || this.user?.displayName || "Colab",
      color: store.state.user?.color || store.session.color || "#00f0b5",
      activeModule: this._presenceDraft.activeModule || store.state.activeModule || "overview",
      cursorX: this._presenceDraft.cursorX,
      cursorY: this._presenceDraft.cursorY,
      targetId: this._presenceDraft.targetId || "",
      selectionText: this._presenceDraft.selectionText || "",
      windowState: this._presenceDraft.windowState || null,
      callHere: this._presenceDraft.callHere || null
    };
  }

  handleLocalPresenceEvent(evt) {
    if (!this.user || !this._liveProjectId || !evt) return;

    // Always keep local draft fresh so the moment a second peer joins we can share current state
    if (evt.kind === "cursor") {
      this._presenceDraft.cursorX = evt.rx;
      this._presenceDraft.cursorY = evt.ry;
    } else if (evt.kind === "focus") {
      if (evt.module) this._presenceDraft.activeModule = evt.module;
      this._presenceDraft.targetId = evt.targetId || "";
      this._presenceDraft.selectionText = evt.selectionText || "";
    } else if (evt.kind === "window") {
      this._presenceDraft.windowState = evt.windowState || null;
    } else if (evt.kind === "call-here") {
      this._presenceDraft.callHere = evt.callHere || null;
    }

    // Zero-peer idle gating: never transmit presence packets while alone in the project
    const canEmit = shouldEmitPresence({
      hasUser: Boolean(this.user),
      hasLiveProject: Boolean(this._liveProjectId),
      wsReady: this._presenceWs?.readyState === 1 && this._presenceJoinedProjectId === this._liveProjectId,
      otherPeerCount: this._otherPeerCount,
      kind: evt.kind
    });
    if (!canEmit) {
      if (evt.kind === "call-here") this._presenceDraft.callHere = null;
      return;
    }

    if (evt.kind === "call-here") {
      this.pushPresenceNow("call-here");
    } else if (evt.kind === "focus" || evt.kind === "window") {
      this.schedulePresencePush(true);
    } else if (evt.kind === "cursor") {
      this.schedulePresencePush(false);
    }
  }

  schedulePresencePush(fast = false) {
    if (this._presenceThrottleTimer) return;
    this._presenceThrottleTimer = setTimeout(() => {
      this._presenceThrottleTimer = null;
      this.pushPresenceNow(fast ? "focus" : "cursor");
    }, fast ? FOCUS_WS_THROTTLE_MS : CURSOR_WS_THROTTLE_MS);
  }

  pushPresenceNow(kind = "cursor") {
    const canEmit = shouldEmitPresence({
      hasUser: Boolean(this.user),
      hasLiveProject: Boolean(this._liveProjectId),
      wsReady: this._presenceWs?.readyState === 1 && this._presenceJoinedProjectId === this._liveProjectId,
      otherPeerCount: this._otherPeerCount,
      kind
    });
    if (!canEmit) return;
    try {
      this._presenceWs.send(JSON.stringify({
        type: "cloud-presence-update",
        payload: this._buildPresenceProfile()
      }));
      if (this._presenceDraft.callHere) {
        this._presenceDraft.callHere = null;
      }
    } catch (_) {
      // Quietly ignore transient socket send errors
    }
  }

  openConflictResolutionModal({ projectIndex, localProject, remoteProject, mergedResult }) {
    if (this._conflictModalOpen || !this.ui?.openModal) return;
    this._conflictModalOpen = true;
    const conflicts = mergedResult?.conflicts || [];
    this.ui.openModal("Conflito de Edição Simultânea", `
      <div class="info-banner" style="margin-bottom:12px;">
        Outro colaborador salvou uma nova revisão (<strong>rev ${esc(remoteProject.rev)}</strong>) enquanto você tinha alterações locais pendentes em <strong>${esc(localProject.name)}</strong>. Um snapshot automático de segurança foi salvo antes desta decisão.
      </div>
      <div style="max-height:180px;overflow:auto;border:1px solid var(--border);border-radius:8px;padding:8px 10px;margin-bottom:14px;font-size:12px;">
        <div style="font-weight:700;margin-bottom:6px;">${conflicts.length} item(ns) alterado(s) simultaneamente:</div>
        ${conflicts.slice(0, 12).map((c) => `
          <div style="display:flex;justify-content:space-between;gap:8px;padding:4px 0;border-bottom:1px solid var(--border);">
            <span><strong>${esc(c.entity)}</strong>: ${esc(c.label)}</span>
            <span class="mono" style="color:var(--muted);">mais recente: ${c.chosen === "local" ? "local" : "nuvem"}</span>
          </div>
        `).join("")}
      </div>
      <div style="display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;">
        <button type="button" class="btn btn-ghost btn-sm" id="cfKeepRemote">Usar versão da nuvem</button>
        <button type="button" class="btn btn-ghost btn-sm" id="cfKeepLocal">Manter minha versão</button>
        <button type="button" class="btn btn-neon btn-sm" id="cfApplyMerge">Mesclar (Recomendado)</button>
      </div>
    `, (body) => {
      const finish = (chosenProject, shouldPush) => {
        this._conflictModalOpen = false;
        this._hydrating = true;
        try {
          store.state.projects[projectIndex] = chosenProject;
          store.save(false, true);
        } finally {
          this._hydrating = false;
        }
        this.ui.closeModal();
        this.renderShell?.();
        if (shouldPush) {
          this._dirtyProjectIds.add(chosenProject.id);
          void this.flushSync(true);
        } else {
          this._dirtyProjectIds.delete(chosenProject.id);
        }
      };
      body.querySelector("#cfKeepRemote")?.addEventListener("click", () => finish(remoteProject, false));
      body.querySelector("#cfKeepLocal")?.addEventListener("click", () => {
        const forced = structuredClone(localProject);
        forced.rev = Math.max(Number(localProject.rev) || 0, Number(remoteProject.rev) || 0) + 1;
        finish(forced, true);
      });
      body.querySelector("#cfApplyMerge")?.addEventListener("click", () => finish(mergedResult.project, true));
    });
  }

  // ==================== SYNC LOOP & PERSISTENT OFFLINE QUEUE ====================

  async _refreshOfflineQueueBadge() {
    try {
      const items = await hybridStorage.listSyncQueue();
      pwaManager.setPendingSyncCount(items.length);
      return items;
    } catch (_) {
      return [];
    }
  }

  async flushOfflineQueue() {
    const queued = await this._refreshOfflineQueueBadge();
    if (!this.user || !queued.length) return { ok: true, flushed: 0 };
    for (const item of queued) {
      if (item.projectId) this._dirtyProjectIds.add(item.projectId);
    }
    const res = await this.flushSync(true);
    if (res?.ok) {
      await hybridStorage.clearSyncQueue();
      pwaManager.setPendingSyncCount(0);
    }
    return res;
  }

  scheduleSync() {
    if (!this.user) return;
    const active = store.getActiveProject();
    if (active?.id) this._dirtyProjectIds.add(active.id);

    // If offline, enqueue persistently in IndexedDB instead of failing network calls
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      this.syncStatus = "offline";
      if (active?.id) {
        void hybridStorage.enqueueSync({
          projectId: active.id,
          rev: Number(active.rev) || 0,
          reason: "offline-edit"
        }).then(() => this._refreshOfflineQueueBadge());
      }
      this.renderAccountIndicators();
      return;
    }

    clearTimeout(this._debounceTimer);
    this.syncStatus = "syncing";
    this.renderAccountIndicators();
    this._debounceTimer = setTimeout(() => {
      void this.flushSync(false);
    }, SYNC_DEBOUNCE_MS);
  }

  async flushSync(showToast = false) {
    if (!this.user) return { ok: false, reason: "Não autenticado." };
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      const active = store.getActiveProject();
      if (active?.id) {
        await hybridStorage.enqueueSync({ projectId: active.id, rev: Number(active.rev) || 0, reason: "offline-flush" });
        await this._refreshOfflineQueueBadge();
      }
      this.syncStatus = "offline";
      this.renderAccountIndicators();
      if (showToast) this.ui?.toast?.("Você está offline. As alterações serão enviadas assim que a conexão voltar.");
      return { ok: false, offline: true, reason: "Offline" };
    }

    clearTimeout(this._debounceTimer);
    if (this._syncInFlight) {
      this._syncQueued = true;
      return { ok: true, queued: true };
    }
    this._syncInFlight = true;
    this.syncStatus = "syncing";
    this.renderAccountIndicators();
    try {
      // Proactive 1 MiB Firestore payload check before writing
      for (const proj of store.state.projects || []) {
        const sizeCheck = assessFirestorePayloadSize(proj);
        if (sizeCheck.status === "critical") {
          this.ui?.toast?.(`Projeto "${proj.name}" atingiu ${sizeCheck.percent}% do limite de 1 MB na nuvem (${sizeCheck.formatted}). Remova anexos antigos ou crie um backup local.`);
        } else if (sizeCheck.status === "warning" && !this._warnedPayloadProjects.has(proj.id)) {
          this._warnedPayloadProjects.add(proj.id);
          this.ui?.toast?.(`Atenção: "${proj.name}" está em ${sizeCheck.percent}% do limite de 1 MB por projeto no Firestore (${sizeCheck.formatted}).`);
        }
      }

      const res = await syncUserWorkspace({
        user: this.user,
        state: store.state,
        knownProjectHashes: this.knownProjectHashes,
        lastProfileHash: this.lastProfileHash
      });
      this.lastProfileHash = res.nextProfileHash;
      let totalWrites = res.writes;

      // Also persist edits to shared projects where user is owner or editor
      for (const proj of store.state.projects || []) {
        const isShared = Boolean(proj._shared || this.sharedProjectIds.has(proj.id));
        if (!isShared) continue;
        const role = proj._sharedRole || (proj.ownerId === this.user.uid ? "owner" : "editor");
        if (role === "viewer") continue;
        try {
          proj.rev = Math.max(1, Number(proj.rev) || 1) + 1;
          const nextHash = await saveSharedProject(this.user, proj);
          if (this.knownSharedHashes.get(proj.id) !== nextHash) {
            this.knownSharedHashes.set(proj.id, nextHash);
            totalWrites++;
          }
          this._dirtyProjectIds.delete(proj.id);
          await hybridStorage.removeSyncQueueItem(proj.id);
        } catch (err) {
          console.warn("[CloudSync] Shared save skipped for", proj.id, err);
        }
      }

      for (const proj of store.state.projects || []) {
        if (!proj._shared) {
          this._dirtyProjectIds.delete(proj.id);
          await hybridStorage.removeSyncQueueItem(proj.id);
        }
      }
      await this._refreshOfflineQueueBadge();

      this.syncStatus = "saved";
      this.lastSyncAt = Date.now();
      this.lastError = "";
      if (showToast) {
        this.ui?.toast(
          totalWrites > 0
            ? `Nuvem atualizada (${totalWrites} alteração(ões) salva(s)).`
            : "Tudo já está sincronizado na nuvem."
        );
      }
      return { ok: true, writes: totalWrites };
    } catch (err) {
      this.syncStatus = "error";
      this.lastError = this.formatAuthError(err);
      // Persist active project to offline queue if failure was network-related
      const active = store.getActiveProject();
      if (active?.id) {
        await hybridStorage.enqueueSync({ projectId: active.id, rev: Number(active.rev) || 0, reason: "sync-retry" });
        await this._refreshOfflineQueueBadge();
      }
      if (showToast) this.ui?.toast(this.lastError);
      return { ok: false, reason: this.lastError };
    } finally {
      this._syncInFlight = false;
      this.renderAccountIndicators();
      if (this._syncQueued) {
        this._syncQueued = false;
        void this.flushSync(false);
      }
    }
  }

  // ==================== INVITES & BADGE ====================

  async refreshIncomingInvites() {
    if (!this.user) {
      this.incomingInvites = [];
      this.updateInviteBadge();
      return [];
    }
    try {
      const list = await listIncomingInvites(this.user);
      this.incomingInvites = list.filter((i) => i.status === "pending");
      this.updateInviteBadge();
      return this.incomingInvites;
    } catch (_) {
      return [];
    }
  }

  updateInviteBadge() {
    const badge = document.getElementById("cloudInviteBadge");
    if (!badge) return;
    const n = this.incomingInvites.length;
    if (n > 0) {
      badge.textContent = String(n);
      badge.style.display = "inline-flex";
    } else {
      badge.style.display = "none";
    }
  }

  buildInviteUrl(inviteId) {
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("invite", inviteId);
    return url.toString();
  }

  async promptAcceptInviteById(inviteId) {
    if (!this.user) {
      this.pendingUrlInviteId = inviteId;
      this.showAuthGate("Entre com sua conta Google para aceitar o convite do projeto.");
      return;
    }
    try {
      const inv = await getProjectInvite(inviteId);
      if (!inv || inv.status === "revoked") {
        this.ui?.toast("Este convite não existe ou foi revogado.");
        return;
      }
      const names = (inv.projectNames || []).join(", ");
      const roleLabel = inv.role === "viewer" ? "Leitor (somente visualização)" : "Editor (edição ao vivo)";
      this.ui?.confirmModal(
        "Aceitar Convite de Projeto?",
        `${inv.ownerName || "Um produtor"} convidou você para colaborar em: ${names || "Projeto"} como ${roleLabel}. Deseja conectar agora?`,
        async () => {
          await this.redeemInviteAndRefresh(inviteId);
        }
      );
    } catch (err) {
      this.ui?.toast(this.formatAuthError(err));
    }
  }

  async redeemInviteAndRefresh(rawInput) {
    if (!this.user) {
      this.showAuthGate("Entre com Google para aceitar convites.");
      return { ok: false };
    }
    const inviteId = extractInviteCode(rawInput);
    if (!inviteId) {
      this.ui?.toast("Cole um link ou código de convite válido (ex: inv-...).");
      return { ok: false };
    }
    try {
      const res = await acceptProjectInvite(this.user, inviteId, {
        displayName: store.state.user?.name || this.user.displayName || "Colab",
        color: store.state.user?.color || store.session.color || "#ff2a85"
      });
      const sharedLoaded = await loadSharedProjectsForUser(this.user);
      this._hydrating = true;
      try {
        for (const sp of sharedLoaded.projects || []) {
          this.sharedProjectIds.add(sp.id);
          const idx = store.state.projects.findIndex((p) => p.id === sp.id);
          if (idx >= 0) store.state.projects[idx] = sp;
          else store.state.projects.push(sp);
        }
        if (res.joinedProjectIds.length) {
          store.state.activeProjectId = res.joinedProjectIds[0];
        }
        store.save(false, true);
      } finally {
        this._hydrating = false;
      }
      await this.refreshIncomingInvites();
      this.renderShell?.();
      this.ensureActiveProjectRealtime();
      this.ui?.toast(`Conectado a ${res.joinedProjectIds.length} projeto(s) em tempo real na nuvem!`);
      return { ok: true, joinedProjectIds: res.joinedProjectIds };
    } catch (err) {
      this.ui?.toast(err?.message || this.formatAuthError(err));
      return { ok: false };
    }
  }

  // ==================== CLOUD SHARE & INVITES MODAL ====================

  openShareModal() {
    if (!this.ui) return;
    if (!this.user) {
      this.ui.openModal(
        "Convidar & Colaboração na Nuvem",
        `
          <div class="cloud-share-guest">
            <div class="cloud-share-hero-icon">${svgIcon("globe", 24)}</div>
            <h4>Colabore em tempo real sem abrir portas no PC</h4>
            <p>Entre com sua conta Google para convidar outras pessoas para 1 ou mais projetos via banco de dados na nuvem — com cursores ao vivo, highlights, seleção de texto e edição simultânea.</p>
            <button type="button" class="btn btn-neon" id="btnShareSignIn">${svgIcon("user", 14)} Entrar com Google</button>
          </div>
        `,
        (body) => {
          body.querySelector("#btnShareSignIn").onclick = () => {
            this.ui.closeModal();
            this.showAuthGate();
          };
        }
      );
      return;
    }

    let tab = this.incomingInvites.length > 0 ? "incoming" : "invite";
    const ownedProjects = (store.state.projects || []).filter(
      (p) => !p._shared || !p.ownerId || p.ownerId === this.user.uid
    );
    const activeProj = store.getActiveProject();
    const selectedIds = new Set(
      activeProj && ownedProjects.some((p) => p.id === activeProj.id)
        ? [activeProj.id]
        : (ownedProjects[0] ? [ownedProjects[0].id] : [])
    );
    let inviteRole = "editor";
    let inviteEmail = "";
    let generatedLink = "";
    let outgoingInvites = [];
    let incomingList = [...this.incomingInvites];
    let membersList = [];
    let loadingLists = false;

    const loadTabData = async (body) => {
      loadingLists = true;
      render(body);
      try {
        const tasks = [
          listOutgoingInvites(this.user).catch(() => []),
          this.refreshIncomingInvites()
        ];
        if (activeProj && (activeProj._shared || this.sharedProjectIds.has(activeProj.id))) {
          tasks.push(listSharedProjectMembers(activeProj.id).catch(() => []));
        }
        const [out, inc, mems] = await Promise.all(tasks);
        outgoingInvites = out || [];
        incomingList = inc || [];
        membersList = mems || [];
      } finally {
        loadingLists = false;
        render(body);
      }
    };

    const render = (body) => {
      const isActiveShared = Boolean(activeProj && (activeProj._shared || this.sharedProjectIds.has(activeProj.id)));
      const isOwnerOfActive = Boolean(activeProj && (!activeProj.ownerId || activeProj.ownerId === this.user.uid));

      body.innerHTML = `
        <div class="cloud-share-wrap">
          <div class="cloud-share-banner">
            <div class="cloud-share-banner-left">
              <span class="dot ${isActiveShared ? "online" : ""}"></span>
              <div>
                <strong>${isActiveShared ? `Sincronia ao vivo ativa: ${esc(activeProj.name)}` : "Colaboração na Nuvem"}</strong>
                <div style="font-size:11.5px;color:var(--muted);">
                  ${isActiveShared
                    ? "Dados do projeto salvos no Firestore; cursores, highlights e seleções fluem via WebSocket (cota zero no Firestore e só transmitem quando há outro colaborador online)."
                    : "Convide pessoas para 1 ou mais projetos. Dados salvos na nuvem e cursores/highlights em tempo real via WebSocket sem consumir cota do Firestore."}
                </div>
              </div>
            </div>
          </div>

          <div class="seg-control" style="margin-bottom:12px;">
            <button type="button" class="seg-btn ${tab === "invite" ? "active" : ""}" data-cstab="invite">${svgIcon("user-plus", 13)} Convidar</button>
            <button type="button" class="seg-btn ${tab === "incoming" ? "active" : ""}" data-cstab="incoming">
              ${svgIcon("mail", 13)} Recebidos / Link ${incomingList.length ? `<span class="chip chip-cyan" style="padding:0 5px;font-size:10px;margin-left:3px;">${incomingList.length}</span>` : ""}
            </button>
            <button type="button" class="seg-btn ${tab === "manage" ? "active" : ""}" data-cstab="manage">${svgIcon("users", 13)} Membros & Links</button>
          </div>

          ${tab === "invite" ? `
            <div class="cloud-share-section">
              <div class="field">
                <label>Selecione 1 ou mais projetos para compartilhar (${selectedIds.size} selecionado(s))</label>
                <div class="cloud-proj-checklist">
                  ${ownedProjects.length ? ownedProjects.map((p) => `
                    <label class="cloud-proj-check-item ${selectedIds.has(p.id) ? "checked" : ""}">
                      <input type="checkbox" data-cs-proj="${esc(p.id)}" ${selectedIds.has(p.id) ? "checked" : ""}>
                      <span class="cloud-proj-check-name">${esc(p.name)}</span>
                      <span class="cloud-proj-check-meta">${esc(p.type || "Evento")}${p._shared || this.sharedProjectIds.has(p.id) ? " • Nuvem" : ""}</span>
                    </label>
                  `).join("") : `<div style="font-size:12px;color:var(--muted);padding:10px;">Crie um projeto primeiro para poder convidar colaboradores.</div>`}
                </div>
              </div>

              <div class="grid-2" style="gap:10px;">
                <div class="field">
                  <label>E-mail do convidado (opcional — deixe vazio para link livre)</label>
                  <input type="email" id="csEmail" value="${esc(inviteEmail)}" placeholder="colega@gmail.com (ou vazio p/ link)">
                </div>
                <div class="field">
                  <label>Permissão</label>
                  <select id="csRole">
                    <option value="editor" ${inviteRole === "editor" ? "selected" : ""}>Editor (editar dados + cursores/highlights)</option>
                    <option value="viewer" ${inviteRole === "viewer" ? "selected" : ""}>Leitor (visualizar + cursores/highlights)</option>
                  </select>
                </div>
              </div>

              <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px;">
                <button type="button" class="btn btn-neon" id="btnCreateCloudInvite" ${!ownedProjects.length ? "disabled" : ""}>
                  ${svgIcon("link", 14)} Gerar Convite na Nuvem
                </button>
              </div>

              ${generatedLink ? `
                <div class="cloud-invite-result">
                  <label style="font-size:11.5px;font-weight:700;color:var(--neon-cyan);">Link de Convite Pronto (envie para o convidado abrir no navegador)</label>
                  <div style="display:flex;gap:6px;margin-top:6px;">
                    <input type="text" id="csGeneratedUrl" value="${esc(generatedLink)}" readonly class="mono" style="font-size:11.5px;">
                    <button type="button" class="btn btn-neon btn-sm" id="btnCopyGeneratedUrl">${svgIcon("copy", 13)} Copiar</button>
                  </div>
                </div>
              ` : ""}
            </div>
          ` : ""}

          ${tab === "incoming" ? `
            <div class="cloud-share-section">
              <div class="field">
                <label>Entrar usando Link ou Código de Convite</label>
                <div style="display:flex;gap:8px;">
                  <input type="text" id="csJoinCode" placeholder="Cole o link (?invite=inv-...) ou código inv-...">
                  <button type="button" class="btn btn-neon btn-sm" id="btnJoinByCode">${svgIcon("check", 13)} Conectar</button>
                </div>
              </div>

              <div class="field" style="margin-top:12px;">
                <label>Convites diretos enviados para ${esc(this.user.email || "sua conta")}</label>
                ${loadingLists ? `<div style="font-size:12px;color:var(--muted);padding:10px;">Verificando convites...</div>` : (
                  incomingList.length ? `
                    <div class="cloud-invite-list">
                      ${incomingList.map((inv) => `
                        <div class="cloud-invite-card">
                          <div>
                            <strong>${esc(inv.ownerName || "Produtor")}</strong>
                            <span class="chip">${inv.role === "viewer" ? "Leitor" : "Editor"}</span>
                            <div style="font-size:11.5px;color:var(--muted);margin-top:3px;">
                              Projetos: ${esc((inv.projectNames || []).join(", "))}
                            </div>
                          </div>
                          <button type="button" class="btn btn-neon btn-sm" data-cs-accept="${esc(inv.id)}">Aceitar</button>
                        </div>
                      `).join("")}
                    </div>
                  ` : `<div style="font-size:12px;color:var(--muted);padding:12px;border:1px dashed var(--border);border-radius:8px;text-align:center;">Nenhum convite direto pendente para o seu e-mail.</div>`
                )}
              </div>
            </div>
          ` : ""}

          ${tab === "manage" ? `
            <div class="cloud-share-section">
              ${activeProj ? `
                <div class="field">
                  <label>Membros do projeto ativo: ${esc(activeProj.name)}</label>
                  ${!isActiveShared ? `
                    <div style="font-size:12px;color:var(--muted);padding:10px;border:1px dashed var(--border);border-radius:8px;">
                      Este projeto ainda é privado. Crie um convite na aba "Convidar" para ativar a colaboração na nuvem.
                    </div>
                  ` : `
                    <div class="cloud-invite-list">
                      ${membersList.map((m) => `
                        <div class="cloud-invite-card">
                          <div style="display:flex;align-items:center;gap:8px;">
                            <span class="peer-dot" style="background:${esc(m.color || "#00f0b5")};width:24px;height:24px;font-size:10px;">${esc((m.displayName || "U").slice(0, 2).toUpperCase())}</span>
                            <div>
                              <strong>${esc(m.displayName || m.email || m.uid)}</strong>
                              <div style="font-size:11px;color:var(--muted);">${esc(m.email || "")} • <strong>${m.role === "owner" ? "Dono" : m.role === "viewer" ? "Leitor" : "Editor"}</strong></div>
                            </div>
                          </div>
                          <div style="display:flex;gap:5px;align-items:center;">
                            ${isOwnerOfActive && m.role !== "owner" ? `
                              <select class="btn-sm" data-cs-mrole="${esc(m.uid)}" style="width:96px;padding:4px 6px;font-size:11.5px;">
                                <option value="editor" ${m.role === "editor" ? "selected" : ""}>Editor</option>
                                <option value="viewer" ${m.role === "viewer" ? "selected" : ""}>Leitor</option>
                              </select>
                              <button type="button" class="btn btn-danger btn-sm" data-cs-mrem="${esc(m.uid)}" title="Remover acesso">${svgIcon("trash", 12)}</button>
                            ` : ""}
                            ${!isOwnerOfActive && m.uid === this.user.uid ? `
                              <button type="button" class="btn btn-danger btn-sm" id="btnLeaveActiveShared">Sair do projeto</button>
                            ` : ""}
                          </div>
                        </div>
                      `).join("")}
                    </div>
                  `}
                </div>
              ` : ""}

              <div class="field" style="margin-top:12px;">
                <label>Convites criados por você</label>
                ${loadingLists ? `<div style="font-size:12px;color:var(--muted);padding:8px;">Carregando...</div>` : (
                  outgoingInvites.length ? `
                    <div class="cloud-invite-list">
                      ${outgoingInvites.map((inv) => `
                        <div class="cloud-invite-card">
                          <div>
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                              <strong>${inv.inviteeEmail ? esc(inv.inviteeEmail) : "Link compartilhável"}</strong>
                              <span class="chip ${inv.status === "pending" ? "chip-cyan" : inv.status === "revoked" ? "chip-danger" : ""}">${esc(inv.status)}</span>
                              <span class="chip">${inv.role === "viewer" ? "Leitor" : "Editor"}</span>
                            </div>
                            <div style="font-size:11px;color:var(--muted);margin-top:3px;">
                              ${esc((inv.projectNames || []).join(", "))}
                            </div>
                          </div>
                          <div style="display:flex;gap:5px;">
                            ${inv.status === "pending" ? `
                              <button type="button" class="btn btn-sm btn-ghost" data-cs-copyinv="${esc(inv.id)}" title="Copiar link">${svgIcon("copy", 12)}</button>
                              <button type="button" class="btn btn-sm btn-danger" data-cs-revoke="${esc(inv.id)}" title="Revogar convite">${svgIcon("close", 12)}</button>
                            ` : ""}
                          </div>
                        </div>
                      `).join("")}
                    </div>
                  ` : `<div style="font-size:12px;color:var(--muted);padding:10px;border:1px dashed var(--border);border-radius:8px;text-align:center;">Você ainda não criou convites na nuvem.</div>`
                )}
              </div>
            </div>
          ` : ""}
        </div>
      `;

      body.querySelectorAll("[data-cstab]").forEach((btn) => {
        btn.onclick = () => {
          tab = btn.dataset.cstab;
          if (tab !== "invite") void loadTabData(body);
          else render(body);
        };
      });

      body.querySelectorAll("[data-cs-proj]").forEach((cb) => {
        cb.onchange = () => {
          const pid = cb.dataset.csProj;
          if (cb.checked) selectedIds.add(pid);
          else selectedIds.delete(pid);
          render(body);
        };
      });

      body.querySelector("#csEmail")?.addEventListener("input", (e) => { inviteEmail = e.target.value; });
      body.querySelector("#csRole")?.addEventListener("change", (e) => { inviteRole = e.target.value; });

      body.querySelector("#btnCreateCloudInvite")?.addEventListener("click", async (e) => {
        const chosen = ownedProjects.filter((p) => selectedIds.has(p.id));
        if (!chosen.length) return this.ui.toast("Selecione pelo menos um projeto.");
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = "Publicando na nuvem...";
        try {
          const res = await createProjectInvite({
            user: this.user,
            projects: chosen,
            inviteeEmail: inviteEmail.trim(),
            role: inviteRole,
            profileMeta: {
              displayName: store.state.user?.name || this.user.displayName || "Produtor",
              color: store.state.user?.color || store.session.color || "#00f0b5"
            }
          });
          for (const pid of res.projectIds) {
            this.sharedProjectIds.add(pid);
            const p = store.state.projects.find((x) => x.id === pid);
            if (p) {
              p._shared = true;
              p._sharedRole = "owner";
            }
          }
          generatedLink = this.buildInviteUrl(res.inviteId);
          this.ensureActiveProjectRealtime();
          this.ui.toast(`Convite criado para ${res.projectIds.length} projeto(s)!`);
          render(body);
        } catch (err) {
          this.ui.toast(this.formatAuthError(err));
          btn.disabled = false;
          btn.innerHTML = `${svgIcon("link", 14)} Gerar Convite na Nuvem`;
        }
      });

      body.querySelector("#btnCopyGeneratedUrl")?.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(generatedLink);
          this.ui.toast("Link de convite copiado!");
        } catch (_) {
          const inp = body.querySelector("#csGeneratedUrl");
          inp?.select();
          this.ui.toast("Selecione e copie o link acima.");
        }
      });

      body.querySelector("#btnJoinByCode")?.addEventListener("click", async (e) => {
        const val = body.querySelector("#csJoinCode")?.value || "";
        const btn = e.currentTarget;
        btn.disabled = true;
        const r = await this.redeemInviteAndRefresh(val);
        btn.disabled = false;
        if (r.ok) this.ui.closeModal();
      });

      body.querySelectorAll("[data-cs-accept]").forEach((btn) => {
        btn.onclick = async () => {
          btn.disabled = true;
          const r = await this.redeemInviteAndRefresh(btn.dataset.csAccept);
          if (r.ok) this.ui.closeModal();
          else btn.disabled = false;
        };
      });

      body.querySelectorAll("[data-cs-copyinv]").forEach((btn) => {
        btn.onclick = async () => {
          const url = this.buildInviteUrl(btn.dataset.csCopyinv);
          try {
            await navigator.clipboard.writeText(url);
            this.ui.toast("Link copiado!");
          } catch (_) {
            this.ui.toast(url);
          }
        };
      });

      body.querySelectorAll("[data-cs-revoke]").forEach((btn) => {
        btn.onclick = async () => {
          await revokeProjectInvite(btn.dataset.csRevoke);
          this.ui.toast("Convite revogado.");
          await loadTabData(body);
        };
      });

      body.querySelectorAll("[data-cs-mrole]").forEach((sel) => {
        sel.onchange = async () => {
          if (!activeProj) return;
          await updateSharedProjectMemberRole(activeProj.id, sel.dataset.csMrole, sel.value);
          this.ui.toast("Permissão atualizada!");
        };
      });

      body.querySelectorAll("[data-cs-mrem]").forEach((btn) => {
        btn.onclick = async () => {
          if (!activeProj) return;
          await removeSharedProjectMember(activeProj.id, btn.dataset.csMrem);
          this.ui.toast("Colaborador removido do projeto.");
          await loadTabData(body);
        };
      });

      body.querySelector("#btnLeaveActiveShared")?.addEventListener("click", async () => {
        if (!activeProj) return;
        const pid = activeProj.id;
        await leaveSharedProject(this.user, pid);
        this.sharedProjectIds.delete(pid);
        this.teardownActiveProjectRealtime();
        this._hydrating = true;
        try {
          store.state.projects = store.state.projects.filter((p) => p.id !== pid);
          store.state.activeProjectId = store.state.projects[0]?.id || null;
          store.save(false, true);
        } finally {
          this._hydrating = false;
        }
        this.renderShell?.();
        this.ui.closeModal();
        this.ui.toast("Você saiu do projeto compartilhado.");
      });
    };

    this.ui.openModal("Convidar & Colaboração na Nuvem", "", (body) => {
      render(body);
      if (tab !== "invite") void loadTabData(body);
    });
  }

  // ==================== ACCOUNT INDICATORS & MODAL ====================

  renderAccountIndicators() {
    const av = document.getElementById("userAvatar");
    const nameEl = document.getElementById("userName");
    const subEl = document.getElementById("collabStatusText");
    const topBtn = document.getElementById("btnCloudAccountTop");

    if (this.user) {
      const displayName = store.state.user?.name || this.user.displayName || this.user.email?.split("@")[0] || "Produtor";
      if (nameEl) nameEl.textContent = displayName;
      if (av) {
        if (this.user.photoURL) {
          av.innerHTML = `<img src="${esc(this.user.photoURL)}" alt="${esc(displayName)}" referrerpolicy="no-referrer" style="width:100%;height:100%;object-fit:cover;border-radius:inherit;">`;
        } else {
          av.textContent = displayName.slice(0, 1).toUpperCase();
        }
      }
      if (subEl) {
        const statusMap = {
          loading: { cls: "dot syncing", txt: "Carregando nuvem..." },
          syncing: { cls: "dot syncing", txt: "Salvando na nuvem..." },
          saved: { cls: "dot online", txt: this._liveProjectId ? "Nuvem ao vivo" : "Nuvem sincronizada" },
          error: { cls: "dot error", txt: "Erro de sincronização" },
          idle: { cls: "dot online", txt: "Conta conectada" }
        };
        const st = statusMap[this.syncStatus] || statusMap.idle;
        subEl.innerHTML = `<span class="${st.cls}"></span> ${esc(st.txt)}`;
      }
      if (topBtn) {
        topBtn.innerHTML = `${svgIcon("user", 14)}<span>${esc(displayName.split(" ")[0])}</span>`;
        topBtn.title = `Conta conectada: ${this.user.email || displayName}`;
      }
    } else {
      if (subEl && !subEl.textContent?.includes("Sala:")) {
        subEl.innerHTML = `<span class="dot"></span> Modo local • Entrar`;
      }
      if (topBtn) {
        topBtn.innerHTML = `${svgIcon("user", 14)}<span>Entrar</span>`;
        topBtn.title = "Entrar com Google para sincronizar seus dados na nuvem";
      }
    }
  }

  openAccountModal() {
    if (!this.ui) return;
    if (!this.user) {
      this.showAuthGate();
      return;
    }

    const displayName = store.state.user?.name || this.user.displayName || "Produtor";
    const email = this.user.email || "";
    const projectsCount = (store.state.projects || []).length;
    const sharedCount = (store.state.projects || []).filter((p) => p._shared || this.sharedProjectIds.has(p.id)).length;
    const lastSyncStr = this.lastSyncAt
      ? new Date(this.lastSyncAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
      : "—";

    this.ui.openModal(
      "Minha Conta na Nuvem",
      `
      <div class="cloud-account-card">
        <div class="cloud-account-avatar">
          ${this.user.photoURL
            ? `<img src="${esc(this.user.photoURL)}" alt="${esc(displayName)}" referrerpolicy="no-referrer">`
            : esc(displayName.slice(0, 1).toUpperCase())}
        </div>
        <div class="cloud-account-meta">
          <strong>${esc(displayName)}</strong>
          <span>${esc(email)}</span>
          <small>Projetos: <strong>${projectsCount}</strong> (${sharedCount} compartilhado(s)) • Última sincronização: ${esc(lastSyncStr)}</small>
        </div>
      </div>

      ${this.lastError ? `<div class="cloud-error-banner">${esc(this.lastError)}</div>` : ""}

      <div class="info-banner" style="margin-top:12px;">
        ${svgIcon("shield", 14)} Seus projetos ficam salvos com segurança no Firestore. Use "Convidar" no topo para compartilhar 1 ou mais projetos em tempo real sem precisar abrir portas locais.
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:16px;flex-wrap:wrap;">
        <button type="button" class="btn btn-danger btn-sm" id="btnCloudSignOut">${svgIcon("logout", 13)} Sair da conta</button>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-ghost btn-sm" id="btnCloudOpenShare">${svgIcon("share", 13)} Convidar</button>
          <button type="button" class="btn btn-neon btn-sm" id="btnCloudSyncNow">${svgIcon("refresh", 13)} Sincronizar agora</button>
        </div>
      </div>
      `,
      (body) => {
        body.querySelector("#btnCloudSyncNow").onclick = async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          btn.textContent = "Sincronizando...";
          await this.flushSync(true);
          this.ui.closeModal();
        };
        body.querySelector("#btnCloudOpenShare").onclick = () => {
          this.ui.closeModal();
          this.openShareModal();
        };
        body.querySelector("#btnCloudSignOut").onclick = async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          btn.textContent = "Saindo...";
          try { await this.flushSync(false); } catch (_) {}
          sessionStorage.removeItem(GUEST_DISMISS_KEY);
          await signOutUser();
          this.ui.closeModal();
          this.ui.toast("Você saiu da sua conta.");
        };
      }
    );
  }
}

export const cloudSync = new CloudSyncController();
