import { store } from "./store.js";
import { esc } from "./utils/helpers.js";
import { svgIcon, hasIcon } from "./utils/icons.js";
import { openDirectMessageWith } from "./modules/ai-chat.js";
import {
  getOpenWindows,
  restoreFloatingWindow,
  minimizeFloatingWindow,
  closeFloatingWindow,
  isGlobalSnapEnabled,
  setGlobalSnapEnabled,
  getWindowGroups,
  createWindowGroup,
  renameWindowGroup,
  duplicateWindowGroup,
  toggleFavoriteWindowGroup,
  deleteWindowGroup,
  removeWindowFromGroup,
  openWindowGroup,
  subscribeWindows
} from "./utils/window-manager.js";
import { computeHubMenuPosition, clamp } from "./utils/ui-geometry.js";

const HIGHLIGHT_TIMEOUT_STEPS = [5, 15, 30, 60];

class CollabEngine {
  constructor() {
    this.ws = null;
    this.peers = new Map(); // peerId -> { user, targetId, selectionText, module, ts, cursor: { rx, ry, ts }, bot }
    this.remoteWindows = new Map(); // peerId -> { user, taskId, title, status, priority, phases, owners, tags, notes, minimized, x, y }
    this.connectedWs = false;
    this.cloudMode = false;
    this.cloudProjectId = "";
    this.cloudRoomLabel = "";
    this.cloudEmitter = null;
    this._seenCloudCalls = new Set();
    this.currentRoom = "";
    this.overlay = null;
    this.cursorLayer = null;
    this.remoteWinLayer = null;
    this.hubRoot = null;
    this.hubMenuOpen = false;
    this.hubPos = { right: 24, bottom: 24, left: null, top: null };
    this.qaSections = { members: true, windows: true, snapGroups: false };
    this.selectedPeerId = null;
    this.onPeersChange = null;
    this.onRemoteState = null;
    this.onNavigateToPeer = null;
    this.onRemoteTaskEdit = null;
    this.onAiEvent = null;
    this.onTeamEvent = null;
    this.onTyping = null;
    this.lastLocalFocus = { targetId: null, selectionText: "", module: "overview", ts: 0 };
    this.lastLocalWindow = null;
    this.lastCursorEmit = 0;
    this._hlRaf = null;
    this._initialized = false;
    this._winUnsub = null;
    this.isHost = false;
    this.hostId = null;
    this.selfId = store.session.userId || store.session.sessionId;
    this.roomToken = "";
    this.roomPassword = "";
    this.profiles = new Map(); // userId -> { userId, name, color, avatar, bio }
    this.onCallHere = null;
    this.onMentionAll = null;
    this.onProfileUpdate = null;
    this.onAuthRequired = null;
    this._boundHubResize = null;
  }

  isLive() {
    return Boolean(this.connectedWs || this.cloudMode);
  }

  getMe() {
    return {
      id: this.selfId,
      userId: this.selfId,
      sessionId: store.session.sessionId,
      name: store.session.name,
      color: store.session.color
    };
  }

  getMyProfile() {
    const u = store.state.user || {};
    return {
      userId: this.selfId,
      name: store.session.name,
      color: store.session.color,
      avatar: u.avatar || "",
      bio: u.bio || ""
    };
  }

  getProfile(userId) {
    if (!userId) return null;
    return this.profiles.get(String(userId)) || null;
  }

  setProfile(profile) {
    if (!profile || !profile.userId) return;
    const prev = this.profiles.get(String(profile.userId)) || {};
    this.profiles.set(String(profile.userId), { ...prev, ...profile });
    const member = store.getActiveProject()?.team?.members?.find(m => m.userId === profile.userId);
    if (member) {
      if (profile.avatar !== undefined) member.avatar = profile.avatar;
      if (profile.bio !== undefined) member.bio = profile.bio;
      if (profile.name) member.name = profile.name;
      if (profile.color) member.color = profile.color;
    }
    this.onProfileUpdate?.(profile);
  }

  broadcastProfile() {
    if (!this.connectedWs) return;
    const profile = this.getMyProfile();
    this.setProfile(profile);
    this.send({ type: "profile-update", profile });
  }

  sendCallHere({ module, targetId, label, to }) {
    if (!this.isLive()) return false;
    const payload = {
      type: "call-here",
      module: String(module || "overview"),
      targetId: targetId || null,
      label: String(label || ""),
      to: Array.isArray(to) && to.length ? to : ["all"],
      from: { userId: this.selfId, name: store.session.name, color: store.session.color },
      ts: Date.now()
    };
    if (this.connectedWs) this.send(payload);
    if (this.cloudMode && this.cloudEmitter) this.cloudEmitter({ kind: "call-here", callHere: payload });
    return true;
  }

  getMyBot() {
    const s = store.state.settings;
    const pol = s.botPolicy || {};
    const customName = (pol.botName || "").trim();
    return {
      id: `bot-${store.session.sessionId}`,
      name: customName || `Bot de ${store.session.name}`,
      ownerId: store.session.sessionId,
      ownerName: store.session.name,
      ownerColor: store.session.color,
      model: s.aiModel || "combo1",
      enabled: pol.enabled !== false,
      accessMode: pol.accessMode || "all",
      allowOthersInGeneral: pol.allowOthersInGeneral !== false,
      allowOthersPrivate: pol.allowOthersPrivate !== false,
      allowOthersExecuteActions: Boolean(pol.allowOthersExecuteActions),
      autoRespondGeneral: Boolean(pol.autoRespondGeneral)
    };
  }

  broadcastBotInfo() {
    if (!this.connectedWs) return;
    this.send({ type: "bot-announce", user: this.getMe(), bot: this.getMyBot() });
  }

  getPrefs() {
    if (!store.state.settings.collabPrefs) {
      store.state.settings.collabPrefs = {
        showHighlights: true,
        showTextSelection: true,
        showCursors: true,
        showRemoteWindows: true,
        mutedPeers: {},
        peerOverrides: {}
      };
    }
    if (!store.state.settings.collabPrefs.mutedPeers) store.state.settings.collabPrefs.mutedPeers = {};
    if (!store.state.settings.collabPrefs.peerOverrides) store.state.settings.collabPrefs.peerOverrides = {};
    return store.state.settings.collabPrefs;
  }

  isPeerMuted(peerId) {
    return Boolean(this.getPrefs().mutedPeers?.[peerId]);
  }

  isPeerFeatureEnabled(peerId, feature) {
    if (this.isPeerMuted(peerId)) return false;
    const ov = this.getPrefs().peerOverrides?.[peerId];
    if (!ov || typeof ov !== "object") return true;
    const aliasMap = {
      showHighlights: "highlights",
      showTextSelection: "textSelection",
      showCursors: "cursors",
      showRemoteWindows: "remoteWindows"
    };
    if (ov[feature] === false) return false;
    const shortKey = aliasMap[feature];
    if (shortKey && ov[shortKey] === false) return false;
    return true;
  }

  cycleHighlightTimeout() {
    const cur = Number(store.state.settings.highlightTimeoutSec) || 30;
    const idx = HIGHLIGHT_TIMEOUT_STEPS.indexOf(cur);
    const next = HIGHLIGHT_TIMEOUT_STEPS[(idx + 1) % HIGHLIGHT_TIMEOUT_STEPS.length];
    store.state.settings.highlightTimeoutSec = next;
    store.save(false, true);
    this.renderHighlights();
    this.renderHub();
    return next;
  }

  init({ onPeersChange, onRemoteState, onNavigateToPeer, onRemoteTaskEdit, onAiEvent, onTeamEvent, onTyping, onCallHere, onProfileUpdate, onMentionAll } = {}) {
    this.overlay = document.getElementById("collabOverlay");
    this.remoteWinLayer = document.getElementById("remoteWindowsLayer");
    this.hubRoot = document.getElementById("collabHubRoot");

    if (!this.cursorLayer) {
      this.cursorLayer = document.createElement("div");
      this.cursorLayer.id = "collabCursorLayer";
      this.cursorLayer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2100;";
      document.body.appendChild(this.cursorLayer);
    }

    this.onPeersChange = onPeersChange || null;
    this.onRemoteState = onRemoteState || null;
    this.onNavigateToPeer = onNavigateToPeer || null;
    this.onRemoteTaskEdit = onRemoteTaskEdit || null;
    this.onAiEvent = onAiEvent || null;
    this.onTeamEvent = onTeamEvent || null;
    this.onTyping = onTyping || null;
    this.onCallHere = onCallHere || null;
    this.onProfileUpdate = onProfileUpdate || null;
    this.onMentionAll = onMentionAll || null;

    if (!this._initialized) {
      this._initialized = true;
      this.bindLocalTracking();

      const scheduleHighlights = () => {
        if (this._hlRaf) return;
        this._hlRaf = requestAnimationFrame(() => {
          this._hlRaf = null;
          this.renderHighlights();
        });
      };

      window.addEventListener("resize", scheduleHighlights);
      document.addEventListener("scroll", scheduleHighlights, true);
      window.addEventListener("beforeunload", () => this.send({ type: "leave", peerId: store.session.sessionId }));

      document.addEventListener("click", (e) => {
        if (this._suppressNextDocClick) {
          this._suppressNextDocClick = false;
          return;
        }
        if (this.hubMenuOpen && !e.target.closest("#collabHubRoot") && !e.target.closest("#collabHubDock") && !e.target.closest(".modal-backdrop")) {
          this.hubMenuOpen = false;
          this.selectedPeerId = null;
          this.renderHub();
        }
      });

      if (typeof subscribeWindows === "function") {
        this._winUnsub = subscribeWindows(() => this.renderHub());
      }

      setInterval(() => this.tickExpiry(), 1000);
    }

    this.renderHub();
  }

  tickExpiry() {
    const now = Date.now();
    const ttlMs = (Number(store.state.settings.highlightTimeoutSec) || 30) * 1000;
    let hlChanged = false;
    let curChanged = false;
    for (const [, p] of this.peers.entries()) {
      if (p.targetId && now - (p.ts || 0) >= ttlMs) {
        p.targetId = null;
        p.selectionText = "";
        hlChanged = true;
      }
      if (p.cursor && now - p.cursor.ts > 12000) {
        p.cursor = null;
        curChanged = true;
      }
    }
    if (hlChanged) this.renderHighlights();
    if (curChanged) this.renderCursors();
  }

  disconnect() {
    if (this.ws) {
      try { this.ws.close(); } catch (_) {}
      this.ws = null;
    }
    this.connectedWs = false;
    if (!this.cloudMode) {
      this.currentRoom = "";
      this.peers.clear();
      this.remoteWindows.clear();
    }
    this.isHost = false;
    this.hostId = null;
    this.notifyPeers();
    this.renderHighlights();
    this.renderCursors();
    this.renderRemoteWindows();
    this.renderHub();
  }

  attachCloudTransport({ projectId, projectName, emitter }) {
    this.cloudMode = true;
    this.cloudProjectId = String(projectId || "");
    this.cloudRoomLabel = `Nuvem: ${String(projectName || "Projeto").slice(0, 20)}`;
    this.cloudEmitter = typeof emitter === "function" ? emitter : null;
    this.selfId = store.session.userId || store.session.sessionId;
    if (!this.connectedWs) {
      this.currentRoom = this.cloudRoomLabel;
    }
    this.notifyPeers();
    this.renderHub();
  }

  detachCloudTransport() {
    if (!this.cloudMode) return;
    this.cloudMode = false;
    this.cloudProjectId = "";
    this.cloudRoomLabel = "";
    this.cloudEmitter = null;
    if (!this.connectedWs) {
      this.currentRoom = "";
      this.peers.clear();
      this.remoteWindows.clear();
    } else {
      // Remove only cloud-sourced peers
      for (const [pid, p] of Array.from(this.peers.entries())) {
        if (p._cloud) {
          this.peers.delete(pid);
          this.remoteWindows.delete(pid);
        }
      }
    }
    this.notifyPeers();
    this.renderHighlights();
    this.renderCursors();
    this.renderRemoteWindows();
    this.renderHub();
  }

  applyCloudPresenceSnapshot(entries = []) {
    if (!this.cloudMode) return;
    const mySess = store.session.sessionId;
    const now = Date.now();
    const STALE_MS = 95000;
    const seenIds = new Set();

    for (const row of entries || []) {
      if (!row || !row.sessionId || row.sessionId === mySess) continue;
      const pingMs = Number(row.lastPingMs || 0);
      if (pingMs > 0 && now - pingMs > STALE_MS) continue;

      const pid = `cloud:${row.sessionId}`;
      seenIds.add(pid);
      const user = {
        id: row.uid || pid,
        userId: row.uid || pid,
        sessionId: row.sessionId,
        name: row.displayName || "Colab",
        color: row.color || "#ff2a85"
      };
      const peer = this.ensurePeer(pid, user);
      peer._cloud = true;
      peer.module = row.activeModule || "overview";
      peer.targetId = row.targetId || null;
      peer.selectionText = row.selectionText || "";
      peer.ts = pingMs || now;

      const cx = Number(row.cursorX);
      const cy = Number(row.cursorY);
      if (Number.isFinite(cx) && Number.isFinite(cy) && cx >= 0 && cy >= 0 && cx <= 1 && cy <= 1) {
        peer.cursor = { rx: cx, ry: cy, ts: pingMs || now };
      } else {
        peer.cursor = null;
      }

      if (row.windowState && typeof row.windowState === "object") {
        this.upsertRemoteWindow(pid, user, row.windowState);
      } else if (this.remoteWindows.has(pid)) {
        this.remoteWindows.delete(pid);
      }

      if (row.callHere && typeof row.callHere === "object" && row.callHere.ts) {
        const callKey = `${pid}:${row.callHere.ts}`;
        if (!this._seenCloudCalls.has(callKey) && now - Number(row.callHere.ts) < 20000) {
          this._seenCloudCalls.add(callKey);
          const targets = Array.isArray(row.callHere.to) ? row.callHere.to : ["all"];
          if (targets.includes("all") || targets.includes(this.selfId) || targets.includes(store.session.name)) {
            this.onCallHere?.(row.callHere);
          }
        }
      }
    }

    for (const [pid, peer] of Array.from(this.peers.entries())) {
      if (peer._cloud && !seenIds.has(pid)) {
        this.peers.delete(pid);
        this.remoteWindows.delete(pid);
      }
    }

    this.notifyPeers();
    this.renderHighlights();
    this.renderCursors();
    this.renderRemoteWindows();
    this.renderHub();
  }

  connectToRoom({ url, room, password = "", token = "", isHost = false }) {
    return new Promise((resolve) => {
      this.disconnect();
      let cleanUrl = String(url || "").trim();
      if (!cleanUrl && typeof window !== "undefined" && window.location?.host) {
        const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
        cleanUrl = `${proto}//${window.location.host}/ws`;
      }
      const cleanRoom = String(room || "").trim() || "sala-producao";
      const cleanToken = String(token || "").trim();
      if (!cleanUrl || !/^wss?:\/\//i.test(cleanUrl)) {
        return resolve({ ok: false, reason: "Endereço WebSocket inválido (use ws://IP:8787)." });
      }

      let settled = false;
      const done = (res) => { if (!settled) { settled = true; resolve(res); } };
      const timeout = setTimeout(() => {
        if (!settled) {
          this.disconnect();
          done({ ok: false, reason: "Tempo esgotado. Verifique se o Host está ativo e a porta 8787 liberada." });
        }
      }, 6500);

      const sendJoin = (ws, resolvedRoom = cleanRoom) => {
        if (ws.readyState !== 1) return;
        this.lastLocalFocus.module = store.state.activeModule;
        ws.send(JSON.stringify({
          type: "join",
          senderId: store.session.sessionId,
          room: resolvedRoom || cleanRoom,
          password: String(password || ""),
          token: cleanToken,
          isHost: Boolean(isHost),
          user: this.getMe(),
          profile: this.getMyProfile(),
          hostId: store.session.userId || store.session.sessionId,
          bot: this.getMyBot(),
          focus: this.lastLocalFocus,
          windowState: this.lastLocalWindow,
          state: isHost ? { projects: this.stripInlineAvatars(store.state.projects), activeProjectId: store.state.activeProjectId } : null
        }));
      };

      try {
        const ws = new WebSocket(cleanUrl);
        this.ws = ws;

        ws.onopen = () => {
          if (this.ws !== ws) return;
          if (cleanToken) {
            ws.send(JSON.stringify({ type: "auth", token: cleanToken, room: cleanRoom, isHost: Boolean(isHost) }));
          } else {
            sendJoin(ws, cleanRoom);
          }
        };

        ws.onmessage = (ev) => {
          if (this.ws !== ws) return;
          let msg;
          try { msg = JSON.parse(ev.data); } catch { return; }

          if (msg.type === "auth-ok") {
            sendJoin(ws, msg.room || cleanRoom);
            return;
          }
          if (msg.type === "auth-error" || msg.type === "join-error") {
            clearTimeout(timeout);
            this.disconnect();
            done({ ok: false, reason: msg.reason || "Acesso negado pela sala." });
            return;
          }
          if (msg.type === "join-ok") {
            clearTimeout(timeout);
            this.connectedWs = true;
            this.currentRoom = msg.room || cleanRoom;
            this.isHost = Boolean(isHost || msg.isHost);
            this.hostId = msg.hostId || this.hostId;
            this.roomToken = cleanToken;
            this.roomPassword = String(password || "");
            store.session.loggedIn = true;
            const proj = store.getActiveProject();
            if (proj && this.isHost) {
              proj.hostId = this.selfId;
              if (!Number.isFinite(Number(proj.rev))) proj.rev = 1;
            }
            this.setProfile(this.getMyProfile());
            this.notifyPeers();
            this.renderHub();
            done({ ok: true, room: this.currentRoom, state: msg.state, isHost: this.isHost });
            return;
          }
          this.handleMessage(msg);
        };

        ws.onerror = () => {
          if (this.ws !== ws) return;
          clearTimeout(timeout);
          this.disconnect();
          done({ ok: false, reason: "Não foi possível conectar ao servidor WebSocket." });
        };

        ws.onclose = () => {
          if (this.ws !== ws) return;
          if (!settled) {
            clearTimeout(timeout);
            done({ ok: false, reason: "Conexão encerrada pelo servidor." });
          }
          this.ws = null;
          this.connectedWs = false;
          this.currentRoom = "";
          this.peers.clear();
          this.remoteWindows.clear();
          this.notifyPeers();
          this.renderHighlights();
          this.renderCursors();
          this.renderRemoteWindows();
          this.renderHub();
        };
      } catch (err) {
        clearTimeout(timeout);
        done({ ok: false, reason: err?.message || "Erro ao abrir conexão." });
      }
    });
  }

  send(payload) {
    if (this.ws && this.ws.readyState === 1) {
      try { this.ws.send(JSON.stringify({ ...payload, senderId: store.session.sessionId })); } catch (_) {}
    }
  }

  // Base64 de avatar/anexo nunca entra no estado sincronizado: avatar vai por profile-update
  // e binário fica no disco (attachmentId + /files/:id).
  stripInlineAvatars(projects) {
    return JSON.parse(JSON.stringify(projects, (key, value) =>
      (key === "avatar" || key === "dataUrl") && typeof value === "string" && value.startsWith("data:") ? "" : value
    ));
  }

  broadcastProjects() {
    if (!this.connectedWs) return;
    const proj = store.getActiveProject();
    if (proj && this.isHost) {
      proj.hostId = this.selfId;
      proj.rev = (Number(proj.rev) || 0) + 1;
    }
    this.send({
      type: "sync-projects",
      projects: this.stripInlineAvatars(store.state.projects),
      activeProjectId: store.state.activeProjectId,
      hostId: this.isHost ? this.selfId : (this.hostId || null),
      fromHost: this.isHost,
      fromUserId: this.selfId,
      rev: Number(proj?.rev) || 0
    });
  }

  broadcastModuleChange(modId) {
    this.lastLocalFocus.module = modId;
    if (this.connectedWs) {
      this.send({
        type: "focus",
        user: this.getMe(),
        targetId: this.lastLocalFocus.targetId,
        selectionText: this.lastLocalFocus.selectionText,
        module: modId,
        ts: Date.now()
      });
    }
    if (this.cloudMode && this.cloudEmitter) {
      this.cloudEmitter({
        kind: "focus",
        module: modId,
        targetId: this.lastLocalFocus.targetId || "",
        selectionText: this.lastLocalFocus.selectionText || ""
      });
    }
  }

  broadcastWindowState(winState) {
    this.lastLocalWindow = winState;
    if (this.connectedWs) {
      if (!winState) this.send({ type: "window-close", user: this.getMe() });
      else this.send({ type: "window-update", user: this.getMe(), windowState: winState });
    }
    if (this.cloudMode && this.cloudEmitter) {
      this.cloudEmitter({ kind: "window", windowState: winState || null });
    }
  }

  broadcastReaction(msgId, emoji, userId) {
    if (!this.connectedWs) return;
    this.send({ type: "reaction-change", msgId, emoji, userId });
  }

  broadcastTeamPermChange(role, perms) {
    if (!this.connectedWs) return;
    this.send({ type: "team-perm-change", role, perms });
  }

  broadcastTeamRoleAssign(memberId, role) {
    if (!this.connectedWs) return;
    this.send({ type: "team-role-assign", memberId, role });
  }

  broadcastTyping(roomId = "general", isTyping = true) {
    if (!this.connectedWs) return;
    this.send({ type: "typing", roomId, isTyping: Boolean(isTyping), user: this.getMe(), ts: Date.now() });
  }

  ensurePeer(senderId, user) {
    let p = this.peers.get(senderId);
    if (!p) {
      p = { id: senderId, user, targetId: null, selectionText: "", module: "overview", ts: Date.now(), cursor: null };
      this.peers.set(senderId, p);
    } else if (user) {
      p.user = user;
    }
    return p;
  }

  handleMessage(msg) {
    if (!msg || msg.senderId === store.session.sessionId) return;

    if (msg.type === "join" && msg.user) {
      const p = this.ensurePeer(msg.senderId, msg.user);
      if (msg.focus) {
        p.targetId = msg.focus.targetId || null;
        p.selectionText = msg.focus.selectionText || "";
        p.module = msg.focus.module || p.module;
        p.ts = msg.focus.ts || Date.now();
      }
      if (msg.user?.userId) this.setProfile({ ...(msg.profile || {}), userId: msg.user.userId, name: msg.user.name, color: msg.user.color });
      if (msg.hostId && !this.hostId) this.hostId = msg.hostId;
      if (msg.windowState) this.upsertRemoteWindow(msg.senderId, msg.user, msg.windowState);
      if (msg.bot) p.bot = msg.bot;
      this.send({ type: "hello", user: this.getMe(), profile: this.getMyProfile(), bot: this.getMyBot(), focus: this.lastLocalFocus, windowState: this.lastLocalWindow });
      this.notifyPeers();
      this.renderHighlights();
      this.renderRemoteWindows();
      this.renderHub();
    } else if (msg.type === "hello" && msg.user) {
      const p = this.ensurePeer(msg.senderId, msg.user);
      if (msg.focus) {
        p.targetId = msg.focus.targetId || null;
        p.selectionText = msg.focus.selectionText || "";
        p.module = msg.focus.module || p.module;
        p.ts = msg.focus.ts || Date.now();
      }
      if (msg.bot) p.bot = msg.bot;
      if (msg.profile?.userId) this.setProfile(msg.profile);
      else if (msg.user?.userId) this.setProfile({ userId: msg.user.userId, name: msg.user.name, color: msg.user.color });
      if (msg.windowState) this.upsertRemoteWindow(msg.senderId, msg.user, msg.windowState);
      this.notifyPeers();
      this.renderHighlights();
      this.renderRemoteWindows();
      this.renderHub();
    } else if (msg.type === "profile-update" && msg.profile) {
      this.setProfile(msg.profile);
      this.notifyPeers();
      this.renderHub();
    } else if (msg.type === "call-here") {
      const targets = Array.isArray(msg.to) ? msg.to : ["all"];
      if (targets.includes("all") || targets.includes(this.selfId) || targets.includes(store.session.name)) {
        this.onCallHere?.(msg);
      }
    } else if (msg.type === "mention-all") {
      this.onMentionAll?.(msg);
    } else if (msg.type === "member-delete" || msg.type === "member-claim") {
      this.onTeamEvent?.(msg);
    } else if (msg.type === "bot-announce" && msg.bot) {
      const p = this.ensurePeer(msg.senderId, msg.user);
      p.bot = msg.bot;
      this.notifyPeers();
      this.onAiEvent?.(msg);
    } else if (msg.type && msg.type.startsWith("ai-")) {
      this.onAiEvent?.(msg);
    } else if (msg.type === "reaction-change" && msg.msgId && msg.emoji && msg.userId) {
      store.toggleReaction(msg.msgId, msg.emoji, msg.userId, false);
      this.onAiEvent?.(msg);
      this.onTeamEvent?.(msg);
    } else if (msg.type === "team-bulk-delete") {
      this.onTeamEvent?.(msg);
    } else if (msg.type === "leave") {
      const pid = msg.peerId || msg.senderId;
      this.peers.delete(pid);
      this.remoteWindows.delete(pid);
      this.notifyPeers();
      this.renderHighlights();
      this.renderCursors();
      this.renderRemoteWindows();
      this.renderHub();
    } else if (msg.type === "focus") {
      const p = this.ensurePeer(msg.senderId, msg.user);
      p.targetId = msg.targetId || null;
      p.selectionText = msg.selectionText || "";
      if (msg.module) p.module = msg.module;
      p.ts = msg.ts || Date.now();
      this.notifyPeers();
      this.renderHighlights();
    } else if (msg.type === "cursor") {
      const p = this.ensurePeer(msg.senderId, msg.user);
      p.cursor = { rx: msg.rx, ry: msg.ry, ts: Date.now() };
      this.renderCursors();
    } else if (msg.type === "typing") {
      this.onTyping?.(msg);
      this.onAiEvent?.(msg);
    } else if (msg.type === "window-update" && msg.windowState) {
      this.ensurePeer(msg.senderId, msg.user);
      this.upsertRemoteWindow(msg.senderId, msg.user, msg.windowState);
      this.renderRemoteWindows();
      this.renderHub();
    } else if (msg.type === "window-coedit" && msg.patch) {
      this.onRemoteTaskEdit?.(msg.patch);
      const rw = this.remoteWindows.get(msg.ownerPeerId);
      if (rw) {
        Object.assign(rw, msg.patch);
        this.renderRemoteWindows();
      }
    } else if (msg.type === "window-close") {
      this.remoteWindows.delete(msg.senderId);
      this.renderRemoteWindows();
      this.renderHub();
    } else if (msg.type === "sync-projects" && Array.isArray(msg.projects)) {
      this.onRemoteState?.(msg.projects, msg.activeProjectId, msg);
    } else if (msg.type === "team-perm-change" && msg.role && msg.perms) {
      const proj = store.getActiveProject();
      if (proj?.team) {
        proj.team.roles = proj.team.roles || { admin: {}, member: {}, viewer: {} };
        proj.team.roles[msg.role] = { ...proj.team.roles[msg.role], ...msg.perms };
        store.save(false, true);
        this.onTeamEvent?.(msg);
      }
    } else if (msg.type === "team-role-assign" && msg.memberId && msg.role) {
      const proj = store.getActiveProject();
      if (proj?.team?.members) {
        const member = proj.team.members.find(m => m.id === msg.memberId);
        if (member) {
          member.role = msg.role;
          store.save(false, true);
          this.onTeamEvent?.(msg);
        }
      }
    }
  }

  upsertRemoteWindow(peerId, user, ws) {
    const prev = this.remoteWindows.get(peerId);
    this.remoteWindows.set(peerId, {
      user,
      ...ws,
      minimized: prev ? prev.minimized : false,
      x: prev?.x ?? (80 + (this.remoteWindows.size * 28) % 180),
      y: prev?.y ?? (90 + (this.remoteWindows.size * 24) % 140)
    });
  }

  jumpToPeer(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    this.onNavigateToPeer?.(peer);
  }

  bindLocalTracking() {
    const emitFocus = (el, selectionText = "") => {
      if (!this.isLive()) return;
      const node = el?.closest?.("[data-collab-id]");
      const targetId = node ? node.getAttribute("data-collab-id") : null;
      if (!targetId) return;
      const now = Date.now();
      this.lastLocalFocus = { targetId, selectionText, module: store.state.activeModule, ts: now };
      if (this.connectedWs) {
        this.send({ type: "focus", user: this.getMe(), targetId, selectionText, module: store.state.activeModule, ts: now });
      }
      if (this.cloudMode && this.cloudEmitter) {
        this.cloudEmitter({ kind: "focus", targetId, selectionText, module: store.state.activeModule });
      }
    };

    const readTextSelection = () => {
      const active = document.activeElement;
      if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) {
        try {
          const s = active.selectionStart, e = active.selectionEnd;
          if (typeof s === "number" && typeof e === "number" && e > s) {
            return { el: active, text: active.value.slice(s, e).trim().slice(0, 32) };
          }
        } catch (_) {}
      }
      const sel = window.getSelection();
      const txt = sel ? sel.toString().trim() : "";
      if (txt.length > 0 && sel.anchorNode) {
        const el = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
        return { el, text: txt.slice(0, 32) };
      }
      return null;
    };

    document.addEventListener("focusin", (e) => {
      const selInfo = readTextSelection();
      if (selInfo) emitFocus(selInfo.el, selInfo.text);
      else emitFocus(e.target, "");
    });
    document.addEventListener("mouseup", (e) => {
      const selInfo = readTextSelection();
      if (selInfo) emitFocus(selInfo.el, selInfo.text);
      else {
        const node = e.target?.closest?.("[data-collab-id]");
        if (node) {
          const tid = node.getAttribute("data-collab-id");
          if (tid !== this.lastLocalFocus.targetId || !this.lastLocalFocus.selectionText) emitFocus(node, "");
        }
      }
    });
    document.addEventListener("keyup", () => {
      const selInfo = readTextSelection();
      if (selInfo) emitFocus(selInfo.el, selInfo.text);
    });
    document.addEventListener("mousemove", (e) => {
      if (!this.isLive()) return;
      const now = Date.now();
      const minGap = this.connectedWs ? 40 : 420;
      if (now - this.lastCursorEmit < minGap) return;
      this.lastCursorEmit = now;
      const rx = e.clientX / Math.max(1, window.innerWidth);
      const ry = e.clientY / Math.max(1, window.innerHeight);
      if (this.connectedWs) {
        this.send({ type: "cursor", user: this.getMe(), rx, ry });
      }
      if (this.cloudMode && this.cloudEmitter) {
        this.cloudEmitter({ kind: "cursor", rx, ry });
      }
    });
  }

  notifyPeers() {
    this.onPeersChange?.(Array.from(this.peers.values()), this.isLive(), this.currentRoom || this.cloudRoomLabel);
  }

  renderHighlights() {
    if (!this.overlay) return;
    this.overlay.innerHTML = "";
    const prefs = this.getPrefs();
    if (!prefs.showHighlights) return;

    const now = Date.now();
    const ttlMs = (Number(store.state.settings.highlightTimeoutSec) || 30) * 1000;
    const winners = new Map();

    for (const [peerId, peer] of this.peers.entries()) {
      if (!peer.targetId || !this.isPeerFeatureEnabled(peerId, "showHighlights")) continue;
      if (now - (peer.ts || 0) >= ttlMs) continue;
      const prev = winners.get(peer.targetId);
      if (!prev || (peer.ts || 0) >= (prev.ts || 0)) winners.set(peer.targetId, peer);
    }

    for (const [targetId, peer] of winners.entries()) {
      const el = document.querySelector(`[data-collab-id="${CSS.escape(targetId)}"]`);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;

      const color = peer.user?.color || "#ff2a85";
      const ring = document.createElement("div");
      ring.className = "collab-ring";
      ring.style.left = `${rect.left - 2}px`;
      ring.style.top = `${rect.top - 2}px`;
      ring.style.width = `${rect.width + 4}px`;
      ring.style.height = `${rect.height + 4}px`;
      ring.style.border = `2px solid ${color}`;
      ring.style.background = `${color}22`;

      const badge = document.createElement("div");
      badge.className = "collab-badge";
      badge.style.background = color;
      const showSel = prefs.showTextSelection && this.isPeerFeatureEnabled(peer.id, "showTextSelection");
      badge.textContent = (showSel && peer.selectionText)
        ? `${peer.user?.name || "Colab"}: "${peer.selectionText}"`
        : (peer.user?.name || "Colab");

      ring.appendChild(badge);
      this.overlay.appendChild(ring);
    }
  }

  renderCursors() {
    if (!this.cursorLayer) return;
    this.cursorLayer.innerHTML = "";
    const prefs = this.getPrefs();
    if (!prefs.showCursors) return;

    const now = Date.now();
    for (const [peerId, peer] of this.peers.entries()) {
      if (!this.isPeerFeatureEnabled(peerId, "showCursors") || !peer.cursor || now - peer.cursor.ts > 12000) continue;
      const x = Math.round(peer.cursor.rx * window.innerWidth);
      const y = Math.round(peer.cursor.ry * window.innerHeight);
      const color = peer.user?.color || "#ff2a85";

      const wrap = document.createElement("div");
      wrap.className = "collab-cursor";
      wrap.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      wrap.innerHTML = `
        <svg viewBox="0 0 24 24" fill="${color}" stroke="#05080d" stroke-width="1.8">
          <path d="M4 2 L20 11 L12.5 13 L9.5 21 Z"/>
        </svg>
        <span class="collab-cursor-tag" style="background:${color};">${esc((peer.user?.name || "Colab").slice(0, 14))}</span>
      `;
      this.cursorLayer.appendChild(wrap);
    }
  }

  renderRemoteWindows() {
    if (!this.remoteWinLayer) return;
    this.remoteWinLayer.innerHTML = "";
    const prefs = this.getPrefs();
    if (!prefs.showRemoteWindows) return;

    for (const [peerId, rw] of this.remoteWindows.entries()) {
      if (!this.isPeerFeatureEnabled(peerId, "showRemoteWindows") || rw.minimized) continue;
      const scope = rw.shareScope || "all";
      if (scope === "private") continue;
      if (scope === "selected") {
        const allowed = Array.isArray(rw.allowedPeers) ? rw.allowedPeers : [];
        if (!allowed.includes(store.session.sessionId) && !allowed.includes(store.session.name)) continue;
      }
      const color = rw.user?.color || "#a855f7";
      const box = document.createElement("div");
      box.className = "remote-float";
      box.style.left = `${rw.x}px`;
      box.style.top = `${rw.y}px`;
      box.style.borderColor = color;

      const phasesVal = Array.isArray(rw.phases) ? rw.phases.join(", ") : "";
      const ownersVal = Array.isArray(rw.owners) ? rw.owners.join(", ") : "";
      const tagsVal = Array.isArray(rw.tags) ? rw.tags.join(", ") : "";
      const extraFields = rw.fields && typeof rw.fields === "object" ? Object.entries(rw.fields) : [];

      box.innerHTML = `
        <div class="remote-float-head" style="background:${color}22;">
          <span>${svgIcon("edit", 12)} Co-editando com ${esc(rw.user?.name || "Colab")} (${esc(rw.taskId || rw.kind || "Janela")})</span>
          <div style="display:flex;gap:4px;">
            <button type="button" class="icon-btn" style="width:24px;height:24px;font-size:12px;" data-rmin="${esc(peerId)}" title="Minimizar para Acesso Rápido">−</button>
          </div>
        </div>
        <div class="remote-float-body">
          <input type="text" data-rc-title="${esc(peerId)}" value="${esc(rw.title || "")}" placeholder="Título..." style="font-weight:700;padding:6px 8px;">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
            <select data-rc-prio="${esc(peerId)}" style="padding:5px 8px;font-size:12px;">
              ${["Crítica", "Alta", "Média", "Baixa"].map(p => `<option ${(rw.priority || "Média") === p ? "selected" : ""}>${p}</option>`).join("")}
            </select>
            <select data-rc-status="${esc(peerId)}" style="padding:5px 8px;font-size:12px;">
              ${[["backlog", "Backlog"], ["todo", "A Fazer"], ["doing", "Em Andamento"], ["review", "Revisão"], ["done", "Concluído"]].map(([id, lbl]) => `<option value="${id}" ${(rw.status || "todo") === id ? "selected" : ""}>${lbl}</option>`).join("")}
            </select>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
            <input type="text" data-rc-phases="${esc(peerId)}" value="${esc(phasesVal)}" placeholder="Fases (vírgula)" style="padding:5px 8px;font-size:11.5px;">
            <input type="text" data-rc-owners="${esc(peerId)}" value="${esc(ownersVal)}" placeholder="Responsáveis (vírgula)" style="padding:5px 8px;font-size:11.5px;">
          </div>
          <input type="text" data-rc-tags="${esc(peerId)}" value="${esc(tagsVal)}" placeholder="Tags (vírgula)" style="padding:5px 8px;font-size:11.5px;">
          ${extraFields.length ? `
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
              ${extraFields.map(([fk, fv]) => `<input type="text" data-rc-field="${esc(fk)}" data-rc-peer="${esc(peerId)}" value="${esc(String(fv ?? ""))}" placeholder="${esc(fk)}" style="padding:5px 8px;font-size:11.5px;">`).join("")}
            </div>
          ` : ""}
          <textarea data-rc-notes="${esc(peerId)}" rows="4" style="min-height:85px;font-size:12.5px;line-height:1.5;" placeholder="Edite a descrição junto em tempo real...">${esc(rw.notes || "")}</textarea>
        </div>
      `;

      const emitCoedit = (patch) => {
        Object.assign(rw, patch);
        this.send({ type: "window-coedit", ownerPeerId: peerId, patch: { taskId: rw.taskId, kind: rw.kind, ...patch } });
        const proj = store.getActiveProject();
        const t = proj?.tasks?.find(x => x.id === rw.taskId);
        if (t) {
          Object.assign(t, patch);
          if (patch.status) {
            t.column = patch.status;
            t.done = patch.status === "done";
          }
          if (patch.owners) t.owner = patch.owners.join(", ");
          if (patch.phases) t.phase = patch.phases[0] || t.phase;
          store.save(true, true);
        }
      };

      box.querySelector(`[data-rc-title="${CSS.escape(peerId)}"]`).oninput = (e) => emitCoedit({ title: e.target.value });
      box.querySelector(`[data-rc-prio="${CSS.escape(peerId)}"]`).onchange = (e) => emitCoedit({ priority: e.target.value });
      box.querySelector(`[data-rc-status="${CSS.escape(peerId)}"]`).onchange = (e) => emitCoedit({ status: e.target.value });
      box.querySelector(`[data-rc-phases="${CSS.escape(peerId)}"]`).oninput = (e) => emitCoedit({ phases: e.target.value.split(",").map(s => s.trim()).filter(Boolean) });
      box.querySelector(`[data-rc-owners="${CSS.escape(peerId)}"]`).oninput = (e) => emitCoedit({ owners: e.target.value.split(",").map(s => s.trim()).filter(Boolean) });
      box.querySelector(`[data-rc-tags="${CSS.escape(peerId)}"]`).oninput = (e) => emitCoedit({ tags: e.target.value.split(",").map(s => s.trim().replace(/^#/, "")).filter(Boolean) });
      box.querySelector(`[data-rc-notes="${CSS.escape(peerId)}"]`).oninput = (e) => emitCoedit({ notes: e.target.value });
      box.querySelectorAll("[data-rc-field]").forEach(inp => {
        inp.oninput = (e) => {
          rw.fields = rw.fields || {};
          rw.fields[inp.dataset.rcField] = e.target.value;
          emitCoedit({ fields: { ...rw.fields } });
        };
      });

      const head = box.querySelector(".remote-float-head");
      head.onmousedown = (e) => {
        if (e.target.closest("button")) return;
        const rect = box.getBoundingClientRect();
        const offX = e.clientX - rect.left, offY = e.clientY - rect.top;
        const onMove = (ev) => {
          rw.x = Math.max(0, Math.min(window.innerWidth - 100, ev.clientX - offX));
          rw.y = Math.max(0, Math.min(window.innerHeight - 60, ev.clientY - offY));
          box.style.left = `${rw.x}px`;
          box.style.top = `${rw.y}px`;
        };
        const onUp = () => {
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
        };
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
      };

      box.querySelector("[data-rmin]").onclick = () => {
        rw.minimized = true;
        this.renderRemoteWindows();
        this.renderHub();
      };

      this.remoteWinLayer.appendChild(box);
    }
  }

  renderHub() {
    if (!this.hubRoot) return;

    // Keep legacy #taskDockRoot empty so only ONE unified Acesso Rápido orb appears
    const legacyDock = document.getElementById("taskDockRoot");
    if (legacyDock && legacyDock.innerHTML) legacyDock.innerHTML = "";

    // Respect user floating orb visibility preference
    if (store.state.settings?.floatingOrbs?.collabHub === false) {
      this.hubRoot.innerHTML = "";
      return;
    }

    const prefs = this.getPrefs();
    const timeoutSec = Number(store.state.settings.highlightTimeoutSec) || 30;
    const peersArr = Array.from(this.peers.entries());
    const minimizedRemoteWins = Array.from(this.remoteWindows.entries()).filter(
      ([pid, rw]) => rw.minimized && this.isPeerFeatureEnabled(pid, "showRemoteWindows")
    );
    const localWins = typeof getOpenWindows === "function" ? (getOpenWindows() || []) : [];
    const totalWinsCount = localWins.length + minimizedRemoteWins.length;
    const snapEnabled = typeof isGlobalSnapEnabled === "function" ? Boolean(isGlobalSnapEnabled()) : false;
    const rawGroups = typeof getWindowGroups === "function" ? (getWindowGroups() || []) : [];
    const winGroups = [...rawGroups].sort((a, b) => Number(Boolean(b.favorite)) - Number(Boolean(a.favorite)));

    if (this.selectedPeerId && !this.peers.has(this.selectedPeerId)) {
      this.selectedPeerId = null;
    }
    const selectedPeer = this.selectedPeerId ? this.peers.get(this.selectedPeerId) : null;

    const isMobile = document.documentElement.classList.contains("stage-mobile");

    if (!isMobile && this.hubPos.left !== null && this.hubPos.top !== null) {
      this.hubPos.left = Math.round(clamp(this.hubPos.left, 8, Math.max(8, window.innerWidth - 62)));
      this.hubPos.top = Math.round(clamp(this.hubPos.top, 8, Math.max(8, window.innerHeight - 62)));
    }

    const posStyle = isMobile
      ? ""
      : (this.hubPos.left !== null
        ? `left:${this.hubPos.left}px;top:${this.hubPos.top}px;right:auto;bottom:auto;`
        : `right:${this.hubPos.right}px;bottom:${this.hubPos.bottom}px;`);

    this.hubRoot.innerHTML = `
      ${isMobile && this.hubMenuOpen ? `<div class="hub-mobile-backdrop" id="hubMobileBackdrop" aria-hidden="true"></div>` : ""}
      <div class="collab-hub-dock ${this.hubMenuOpen ? "hub-open" : ""}" id="collabHubDock" style="${posStyle}">
        <div class="hub-menu quick-access-menu glass-strong ${this.hubMenuOpen ? "open" : ""}" id="hubMenu" role="dialog" aria-label="Acesso Rápido">
          <div class="hub-sheet-handle" aria-hidden="true"><span></span></div>
          <div class="hub-menu-head" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <strong style="font-family:var(--font-display);font-size:12.5px;letter-spacing:0.4px;display:inline-flex;align-items:center;gap:6px;">${svgIcon("zap", 14)} ACESSO RÁPIDO</strong>
            <div style="display:inline-flex;align-items:center;gap:6px;">
              <span class="chip ${this.isLive() ? "chip-cyan" : ""}">${this.isLive() ? esc(this.currentRoom || this.cloudRoomLabel) : "Offline"}</span>
              <button type="button" class="icon-btn hub-mobile-close-btn" id="hubMobileCloseBtn" title="Fechar Acesso Rápido" aria-label="Fechar Acesso Rápido">${svgIcon("close", 14)}</button>
            </div>
          </div>

          <div class="hub-icon-bar" role="group" aria-label="Controles visuais de colaboração">
            <button type="button" class="hub-icon-btn ${prefs.showHighlights ? "active" : ""}" data-hpref="showHighlights" title="Highlights da equipe (${prefs.showHighlights ? "Ativo" : "Inativo"})" aria-pressed="${prefs.showHighlights}">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="4"></rect>
                <circle cx="12" cy="12" r="3"></circle>
              </svg>
            </button>
            <button type="button" class="hub-icon-btn ${prefs.showTextSelection ? "active" : ""}" data-hpref="showTextSelection" title="Seleções de texto (${prefs.showTextSelection ? "Ativo" : "Inativo"})" aria-pressed="${prefs.showTextSelection}">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4 7V4h16v3"></path>
                <path d="M9 20h6"></path>
                <path d="M12 4v16"></path>
              </svg>
            </button>
            <button type="button" class="hub-icon-btn ${prefs.showCursors ? "active" : ""}" data-hpref="showCursors" title="Cursores da equipe (${prefs.showCursors ? "Ativo" : "Inativo"})" aria-pressed="${prefs.showCursors}">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4 3l16 9-7.5 2L9.5 21 4 3z"></path>
              </svg>
            </button>
            <button type="button" class="hub-icon-btn ${prefs.showRemoteWindows ? "active" : ""}" data-hpref="showRemoteWindows" title="Janelas remotas de co-edição (${prefs.showRemoteWindows ? "Ativo" : "Inativo"})" aria-pressed="${prefs.showRemoteWindows}">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="2" y="4" width="14" height="11" rx="2"></rect>
                <path d="M8 19h12a2 2 0 0 0 2-2V9"></path>
              </svg>
            </button>
            <button type="button" class="hub-icon-btn active" data-htimeout="1" title="Tempo de Highlight: ${timeoutSec}s (clique para alternar: 5s / 15s / 30s / 60s)" aria-label="Tempo de Highlight: ${timeoutSec} segundos">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="13" r="8"></circle>
                <path d="M12 9v4l2.5 1.5"></path>
                <path d="M9 2h6"></path>
              </svg>
              <span class="hub-timeout-badge">${timeoutSec}s</span>
            </button>
          </div>

          <!-- Section: Connected Members Mini-Avatars -->
          <div class="qa-section">
            <button type="button" class="qa-section-head" data-qa-sec="members">
              <span style="display:inline-flex;align-items:center;gap:5px;">${svgIcon("users", 12)} Membros Conectados (${peersArr.length})</span>
              <span>${svgIcon(this.qaSections.members ? "chevron-down" : "chevron-right", 12)}</span>
            </button>
            ${this.qaSections.members ? `
              <div class="qa-section-body">
                ${peersArr.length ? `
                  <div class="qa-avatar-strip">
                    ${peersArr.map(([pid, p]) => {
                      const nm = p.user?.name || "Colab";
                      const initials = nm.split(/\s+/).map(s => s[0]).join("").slice(0, 2).toUpperCase() || "C";
                      const muted = this.isPeerMuted(pid);
                      const isSel = this.selectedPeerId === pid;
                      return `
                        <button type="button" class="qa-member-orb ${muted ? "muted" : ""} ${isSel ? "selected" : ""}" data-qa-peer="${esc(pid)}" style="background:${p.user?.color || "#ff2a85"};" title="${esc(nm)} (${esc(p.module || "overview")}) — clique para opções">
                          ${esc(initials)}
                        </button>
                      `;
                    }).join("")}
                  </div>
                  ${selectedPeer ? `
                    <div class="qa-member-popover">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                        <strong style="font-size:12px;">${esc(selectedPeer.user?.name || "Colab")}</strong>
                        <span style="font-size:10.5px;color:var(--muted);font-family:var(--font-mono);">${svgIcon("map-pin", 11)} ${esc(selectedPeer.module || "overview")}</span>
                      </div>
                      <div class="qa-member-actions">
                        <button type="button" class="btn btn-sm btn-neon" data-hjump="${esc(this.selectedPeerId)}">${svgIcon("eye", 13)} Ir até onde está</button>
                        <button type="button" class="btn btn-sm" data-hdm="${esc(selectedPeer.user?.name || "")}">${svgIcon("mail", 13)} Chat privado</button>
                      </div>
                      <label style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--muted);cursor:pointer;">
                        <input type="checkbox" data-hpeer="${esc(this.selectedPeerId)}" ${!this.isPeerMuted(this.selectedPeerId) ? "checked" : ""}>
                        Mostrar highlights/cursores deste membro
                      </label>
                    </div>
                  ` : `<div style="font-size:10.5px;color:var(--muted);">Clique em um avatar para ir até ele ou abrir chat privado.</div>`}
                ` : `<div style="font-size:11.5px;color:var(--muted);">Nenhum outro membro conectado.</div>`}
              </div>
            ` : ""}
          </div>

          <!-- Section: Open & Minimized Floating Windows -->
          <div class="qa-section">
            <button type="button" class="qa-section-head" data-qa-sec="windows">
              <span style="display:inline-flex;align-items:center;gap:5px;">${svgIcon("windows", 12)} Janelas Abertas / Minimizadas (${totalWinsCount})</span>
              <span>${svgIcon(this.qaSections.windows ? "chevron-down" : "chevron-right", 12)}</span>
            </button>
            ${this.qaSections.windows ? `
              <div class="qa-section-body">
                ${localWins.length ? localWins.map(w => `
                  <div class="qa-win-row">
                    <button type="button" class="qa-win-main" data-qa-wrestore="${esc(w.id)}" title="${w.minimized ? "Restaurar janela" : "Focar janela"}">
                      <span>${hasIcon(w.icon) ? svgIcon(w.icon, 13) : svgIcon("window", 13)}</span>
                      <span class="qa-win-title">${esc(w.title || w.id)}</span>
                      ${w.minimized ? `<span class="chip chip-warn" style="font-size:9.5px;padding:0 5px;">Min</span>` : `<span class="chip chip-cyan" style="font-size:9.5px;padding:0 5px;">Ativa</span>`}
                    </button>
                    <div class="qa-win-btns">
                      <button type="button" class="qa-mini-btn" data-qa-wtoggle="${esc(w.id)}" data-min="${w.minimized ? "1" : "0"}" title="${w.minimized ? "Restaurar" : "Minimizar"}">${svgIcon(w.minimized ? "maximize" : "minus", 11)}</button>
                      <button type="button" class="qa-mini-btn danger" data-qa-wclose="${esc(w.id)}" title="Fechar janela">${svgIcon("close", 11)}</button>
                    </div>
                  </div>
                `).join("") : ""}
                ${minimizedRemoteWins.map(([pid, rw]) => `
                  <div class="qa-win-row">
                    <button type="button" class="qa-win-main" data-rexpand="${esc(pid)}" title="Expandir co-edição de ${esc(rw.user?.name || "Colab")}">
                      <span style="width:9px;height:9px;border-radius:50%;background:${rw.user?.color || "#a855f7"};flex-shrink:0;"></span>
                      <span class="qa-win-title">${esc(rw.title || "Co-edição")}</span>
                      <span class="chip chip-purple" style="font-size:9.5px;padding:0 5px;">Remota</span>
                    </button>
                  </div>
                `).join("")}
                ${!totalWinsCount ? `<div style="font-size:11.5px;color:var(--muted);">Nenhuma janela flutuante aberta.</div>` : ""}
              </div>
            ` : ""}
          </div>

          <!-- Section: Collapsible Snap & Window Groups -->
          <div class="qa-section">
            <button type="button" class="qa-section-head" data-qa-sec="snapGroups">
              <span style="display:inline-flex;align-items:center;gap:5px;">${svgIcon("magnet", 12)} Snap & Grupos de Janelas (${winGroups.length})</span>
              <span>${svgIcon(this.qaSections.snapGroups ? "chevron-down" : "chevron-right", 12)}</span>
            </button>
            ${this.qaSections.snapGroups ? `
              <div class="qa-section-body">
                <div class="qa-snap-bar">
                  <button type="button" class="qa-snap-toggle ${snapEnabled ? "active" : ""}" id="qaSnapMasterBtn" aria-pressed="${snapEnabled}">
                    ${svgIcon("magnet", 14)}
                    <span>${snapEnabled ? "Snap Habilitado" : "Habilitar Snap"}</span>
                  </button>
                  ${localWins.length >= 2 ? `<button type="button" class="micro-btn" id="qaCreateGroupBtn" title="Agrupar janelas abertas">+ Grupo</button>` : ""}
                </div>
                ${winGroups.length ? winGroups.map(g => {
                  const winIds = Array.isArray(g.windowIds) ? g.windowIds : (Array.isArray(g.winIds) ? g.winIds : []);
                  return `
                    <div class="qa-group-card ${g.favorite ? "favorite" : ""}">
                      <div class="qa-group-head">
                        <button type="button" class="qa-mini-btn fav ${g.favorite ? "active" : ""}" data-qa-gfav="${esc(g.id)}" title="${g.favorite ? "Remover dos favoritos" : "Favoritar grupo"}">${svgIcon("star", 11)}</button>
                        <button type="button" class="qa-group-name" data-qa-gopen="${esc(g.id)}" style="background:none;border:none;padding:0;color:var(--text);cursor:pointer;text-align:left;" title="Clique para restaurar e reabrir todas as janelas deste grupo">${esc(g.name || "Grupo")} <span style="color:var(--muted);font-weight:400;">(${winIds.length})</span></button>
                        <div class="qa-win-btns">
                          <button type="button" class="qa-mini-btn" data-qa-grename="${esc(g.id)}" title="Renomear grupo">${svgIcon("edit", 11)}</button>
                          <button type="button" class="qa-mini-btn" data-qa-gdup="${esc(g.id)}" title="Duplicar grupo">${svgIcon("duplicate", 11)}</button>
                          <button type="button" class="qa-mini-btn danger" data-qa-gdel="${esc(g.id)}" title="Excluir grupo">${svgIcon("trash", 11)}</button>
                        </div>
                      </div>
                      ${winIds.length ? `
                        <div class="qa-group-wins">
                          ${winIds.map(wid => {
                            const wObj = localWins.find(x => x.id === wid);
                            const wLabel = wObj?.title || g.meta?.[wid]?.title || wid;
                            return `
                              <span class="qa-group-win-chip">
                                <span style="max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(wLabel)}">${esc(wLabel)}</span>
                                <button type="button" data-qa-grm-win="${esc(g.id)}" data-win-id="${esc(wid)}" title="Remover janela do grupo">${svgIcon("close", 10)}</button>
                              </span>
                            `;
                          }).join("")}
                        </div>
                      ` : `<div style="font-size:10.5px;color:var(--muted);">Grupo vazio</div>`}
                    </div>
                  `;
                }).join("") : `<div style="font-size:11px;color:var(--muted);">Ative o Snap e aproxime as bordas de duas janelas para agrupá-las automaticamente.</div>`}
              </div>
            ` : ""}
          </div>
        </div>

        <div class="hub-cluster">
          <div class="hub-satellites">
            ${minimizedRemoteWins.map(([pid, rw]) => `
              <button type="button" class="sat-orb" data-rexpand="${esc(pid)}" style="background:${rw.user?.color || "#a855f7"};" title="Expandir edição de ${esc(rw.user?.name || "Colab")}: ${esc(rw.title || "Tarefa")}">
                ${esc((rw.user?.name || "C").slice(0, 2).toUpperCase())}
              </button>
            `).join("")}
          </div>
          <button type="button" class="hub-main-orb" id="hubMainOrb" title="Acesso Rápido • Arraste para mover • Clique para abrir" aria-label="Acesso Rápido">
            <svg class="orb-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>
            </svg>
            ${totalWinsCount > 0 ? `<span class="hub-orb-badge" title="${totalWinsCount} janela(s)">${totalWinsCount}</span>` : ""}
          </button>
        </div>
      </div>
    `;

    const dock = this.hubRoot.querySelector("#collabHubDock");
    const orb = this.hubRoot.querySelector("#hubMainOrb");
    let moved = false;

    if (!this._boundHubResize) {
      this._boundHubResize = () => {
        const mobileNow = document.documentElement.classList.contains("stage-mobile");
        const d = this.hubRoot?.querySelector("#collabHubDock");
        if (d) {
          if (mobileNow) {
            d.style.left = "";
            d.style.top = "";
            d.style.right = "";
            d.style.bottom = "";
          } else if (this.hubPos.left !== null && this.hubPos.top !== null) {
            this.hubPos.left = Math.round(clamp(this.hubPos.left, 8, Math.max(8, window.innerWidth - 62)));
            this.hubPos.top = Math.round(clamp(this.hubPos.top, 8, Math.max(8, window.innerHeight - 62)));
            d.style.left = `${this.hubPos.left}px`;
            d.style.top = `${this.hubPos.top}px`;
          }
        }
        this.positionHubMenu();
      };
      window.addEventListener("resize", this._boundHubResize);
    }

    const mobileBackdrop = this.hubRoot.querySelector("#hubMobileBackdrop");
    if (mobileBackdrop) {
      mobileBackdrop.onclick = (e) => {
        e.stopPropagation();
        this.hubMenuOpen = false;
        this.renderHub();
      };
    }
    const mobileCloseBtn = this.hubRoot.querySelector("#hubMobileCloseBtn");
    if (mobileCloseBtn) {
      mobileCloseBtn.onclick = (e) => {
        e.stopPropagation();
        this.hubMenuOpen = false;
        this.renderHub();
      };
    }

    orb.onclick = (e) => {
      e.stopPropagation();
      if (document.documentElement.classList.contains("stage-mobile")) {
        this._suppressNextDocClick = true;
        setTimeout(() => { this._suppressNextDocClick = false; }, 60);
        this.hubMenuOpen = !this.hubMenuOpen;
        this.renderHub();
      }
    };

    orb.onmousedown = (e) => {
      if (document.documentElement.classList.contains("stage-mobile")) return;
      e.stopPropagation();
      moved = false;
      const startX = e.clientX, startY = e.clientY;
      const rect = dock.getBoundingClientRect();
      const offX = e.clientX - rect.left, offY = e.clientY - rect.top;
      const onMove = (ev) => {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 5) moved = true;
        if (!moved) return;
        this.hubPos.left = Math.round(clamp(ev.clientX - offX, 8, Math.max(8, window.innerWidth - rect.width - 8)));
        this.hubPos.top = Math.round(clamp(ev.clientY - offY, 8, Math.max(8, window.innerHeight - rect.height - 8)));
        dock.style.right = "auto";
        dock.style.bottom = "auto";
        dock.style.left = `${this.hubPos.left}px`;
        dock.style.top = `${this.hubPos.top}px`;
        if (this.hubMenuOpen) this.positionHubMenu();
      };
      const onUp = () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        if (!moved) {
          this._suppressNextDocClick = true;
          setTimeout(() => { this._suppressNextDocClick = false; }, 60);
          this.hubMenuOpen = !this.hubMenuOpen;
          this.renderHub();
        } else if (this.hubMenuOpen) {
          this.positionHubMenu();
        }
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    };

    if (this.hubMenuOpen) {
      this.positionHubMenu();
      requestAnimationFrame(() => this.positionHubMenu());
    }

    // Multiplayer visual toggles
    this.hubRoot.querySelectorAll("[data-hpref]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const key = btn.dataset.hpref;
        prefs[key] = !prefs[key];
        store.save(false, true);
        this.renderHighlights();
        this.renderCursors();
        this.renderRemoteWindows();
        this.renderHub();
      };
    });

    // Highlight timeout cycler (5s / 15s / 30s / 60s)
    const timeoutBtn = this.hubRoot.querySelector("[data-htimeout]");
    if (timeoutBtn) {
      timeoutBtn.onclick = (e) => {
        e.stopPropagation();
        const next = this.cycleHighlightTimeout();
        window.stageUi?.toast?.(`Tempo de highlight: ${next}s`);
      };
    }

    // Collapsible sections
    this.hubRoot.querySelectorAll("[data-qa-sec]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const sec = btn.dataset.qaSec;
        this.qaSections[sec] = !this.qaSections[sec];
        this.renderHub();
      };
    });

    // Connected member mini-avatar click
    this.hubRoot.querySelectorAll("[data-qa-peer]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const pid = btn.dataset.qaPeer;
        this.selectedPeerId = this.selectedPeerId === pid ? null : pid;
        this.renderHub();
      };
    });

    this.hubRoot.querySelectorAll("[data-hjump]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        this.jumpToPeer(btn.dataset.hjump);
        this.hubMenuOpen = false;
        this.renderHub();
      };
    });

    this.hubRoot.querySelectorAll("[data-hdm]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const targetName = btn.dataset.hdm;
        this.hubMenuOpen = false;
        this.renderHub();
        if (targetName) {
          if (typeof openDirectMessageWith === "function") openDirectMessageWith(targetName, window.stageUi);
          else window.navigateTo?.("ai", null, { chatUser: targetName });
        }
      };
    });

    this.hubRoot.querySelectorAll("[data-hpeer]").forEach(chk => {
      chk.onchange = (e) => {
        e.stopPropagation();
        prefs.mutedPeers = prefs.mutedPeers || {};
        if (chk.checked) delete prefs.mutedPeers[chk.dataset.hpeer];
        else prefs.mutedPeers[chk.dataset.hpeer] = true;
        store.save(false, true);
        this.renderHighlights();
        this.renderCursors();
        this.renderRemoteWindows();
        this.renderHub();
      };
    });

    // Local floating windows controls
    this.hubRoot.querySelectorAll("[data-qa-wrestore]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        restoreFloatingWindow?.(btn.dataset.qaWrestore);
        this.hubMenuOpen = false;
        this.renderHub();
      };
    });
    this.hubRoot.querySelectorAll("[data-qa-wtoggle]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        if (btn.dataset.min === "1") restoreFloatingWindow?.(btn.dataset.qaWtoggle);
        else minimizeFloatingWindow?.(btn.dataset.qaWtoggle);
        this.renderHub();
      };
    });
    this.hubRoot.querySelectorAll("[data-qa-wclose]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        closeFloatingWindow?.(btn.dataset.qaWclose);
        this.renderHub();
      };
    });

    // Remote co-edit window expand
    this.hubRoot.querySelectorAll("[data-rexpand]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const rw = this.remoteWindows.get(btn.dataset.rexpand);
        if (rw) {
          rw.minimized = false;
          this.renderRemoteWindows();
          this.renderHub();
        }
      };
    });

    // Master Snap toggle & Window Group management
    const snapBtn = this.hubRoot.querySelector("#qaSnapMasterBtn");
    if (snapBtn) {
      snapBtn.onclick = (e) => {
        e.stopPropagation();
        setGlobalSnapEnabled?.(!snapEnabled);
        this.renderHub();
      };
    }

    const createGrpBtn = this.hubRoot.querySelector("#qaCreateGroupBtn");
    if (createGrpBtn) {
      createGrpBtn.onclick = (e) => {
        e.stopPropagation();
        window.stageUi?.promptModal?.("Novo Grupo de Janelas", "Nome do grupo", "Ex: Tarefa + Financeiro", (val) => {
          createWindowGroup?.(val, localWins.map(w => w.id));
          this.renderHub();
        });
      };
    }

    this.hubRoot.querySelectorAll("[data-qa-gopen]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        openWindowGroup?.(btn.dataset.qaGopen);
        this.hubMenuOpen = false;
        this.renderHub();
      };
    });

    this.hubRoot.querySelectorAll("[data-qa-gfav]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        toggleFavoriteWindowGroup?.(btn.dataset.qaGfav);
        this.renderHub();
      };
    });

    this.hubRoot.querySelectorAll("[data-qa-grename]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const gid = btn.dataset.qaGrename;
        const grp = winGroups.find(g => g.id === gid);
        window.stageUi?.promptModal?.("Renomear Grupo", "Novo nome do grupo", grp?.name || "Grupo", (val) => {
          renameWindowGroup?.(gid, val);
          this.renderHub();
        });
      };
    });

    this.hubRoot.querySelectorAll("[data-qa-gdup]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        duplicateWindowGroup?.(btn.dataset.qaGdup);
        this.renderHub();
      };
    });

    this.hubRoot.querySelectorAll("[data-qa-gdel]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const gid = btn.dataset.qaGdel;
        const grp = winGroups.find(g => g.id === gid);
        window.stageUi?.confirmModal?.("Excluir Grupo?", `Remover o grupo "${grp?.name || "Grupo"}"? As janelas abertas não serão fechadas.`, () => {
          deleteWindowGroup?.(gid);
          this.renderHub();
        });
      };
    });

    this.hubRoot.querySelectorAll("[data-qa-grm-win]").forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        removeWindowFromGroup?.(btn.dataset.qaGrmWin, btn.dataset.winId);
        this.renderHub();
      };
    });
  }

  positionHubMenu() {
    if (!this.hubRoot || !this.hubMenuOpen) return;
    const menu = this.hubRoot.querySelector("#hubMenu");
    const orb = this.hubRoot.querySelector("#hubMainOrb");
    if (!menu || !orb) return;

    // On mobile viewports, render #hubMenu as a full-width thumb-friendly bottom sheet via CSS
    if (document.documentElement.classList.contains("stage-mobile")) {
      menu.style.position = "";
      menu.style.left = "";
      menu.style.top = "";
      menu.style.right = "";
      menu.style.bottom = "";
      menu.style.maxHeight = "";
      menu.style.maxWidth = "";
      menu.dataset.placement = "mobile-sheet";
      return;
    }

    const orbRect = orb.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 12;

    menu.style.position = "fixed";
    menu.style.right = "auto";
    menu.style.bottom = "auto";
    menu.style.maxHeight = `${Math.max(180, vh - margin * 2)}px`;
    menu.style.maxWidth = `${Math.max(220, vw - margin * 2)}px`;

    const measuredW = menu.offsetWidth || 304;
    const measuredH = Math.min(vh - margin * 2, menu.scrollHeight || menu.offsetHeight || 380);

    const pos = computeHubMenuPosition({
      orbRect,
      menuWidth: measuredW,
      menuHeight: measuredH,
      viewportWidth: vw,
      viewportHeight: vh,
      gap: 10,
      margin
    });

    menu.style.left = `${pos.left}px`;
    menu.style.top = `${pos.top}px`;
    menu.dataset.placement = pos.placement;
  }
}

export const collab = new CollabEngine();
window.collab = collab;
