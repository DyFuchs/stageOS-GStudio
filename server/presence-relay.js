/**
 * STAGE//OS — Zero-Firestore-Quota WebSocket Presence Relay Hub
 * Handles ephemeral real-time presence (cursors, highlights, text selections,
 * shared window previews, call-here pings) in memory on the Node.js server.
 *
 * Security:
 * - Room join requires server-side Firebase ID token + SharedProject membership verification.
 * - Strict ID validation, payload size bounds, field sanitization, and per-socket rate limiting.
 * - Zero broadcast / zero traffic when a user is alone in a room (peerCount <= 1).
 */

const ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const MAX_PAYLOAD_BYTES = 12 * 1024;

function isValidPresenceId(val) {
  return typeof val === "string" && ID_RE.test(val);
}

function clampNum(val, min, max, fallback = -1) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function cleanStr(val, maxLen, fallback = "") {
  if (typeof val !== "string") return fallback;
  return val.slice(0, maxLen);
}

function sanitizeJsonSubObj(obj, maxBytes = 6000) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  try {
    const raw = JSON.stringify(obj);
    if (raw.length > maxBytes) return null;
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

function sanitizePresencePayload(raw = {}, { uid, sessionId, nowMs = Date.now() } = {}) {
  const safeColor = typeof raw.color === "string" && HEX_COLOR_RE.test(raw.color)
    ? raw.color
    : "#00f0b5";

  return {
    sessionId: String(sessionId || ""),
    uid: String(uid || ""),
    displayName: cleanStr(raw.displayName, 120, "Colab") || "Colab",
    color: safeColor,
    activeModule: cleanStr(raw.activeModule, 48, "overview") || "overview",
    cursorX: clampNum(raw.cursorX, -1, 2, -1),
    cursorY: clampNum(raw.cursorY, -1, 2, -1),
    targetId: cleanStr(raw.targetId, 160, ""),
    selectionText: cleanStr(raw.selectionText, 64, ""),
    windowState: sanitizeJsonSubObj(raw.windowState, 6000),
    callHere: sanitizeJsonSubObj(raw.callHere, 1500),
    lastPingMs: Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()
  };
}

/**
 * Extracts the uid (sub / user_id) from a JWT payload without trusting it.
 * Actual cryptographic signature, expiry, and Firestore membership checks are
 * performed by Firestore REST API using Authorization: Bearer <idToken>.
 */
function decodeJwtUidUnsafe(idToken) {
  if (typeof idToken !== "string") return null;
  const parts = idToken.split(".");
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const json = Buffer.from(padded, "base64").toString("utf8");
    const payload = JSON.parse(json);
    const uid = payload.user_id || payload.sub || "";
    if (!isValidPresenceId(uid)) return null;
    if (payload.exp && Number(payload.exp) * 1000 < Date.now() - 5000) return null;
    return uid;
  } catch (_) {
    return null;
  }
}

function safeSend(ws, data) {
  if (!ws || ws.readyState !== 1) return;
  try {
    ws.send(JSON.stringify(data));
  } catch (_) {}
}

function createPresenceHub({
  verifyMembership,
  now = () => Date.now(),
  maxRatePerSec = 30
} = {}) {
  const rooms = new Map(); // projectId -> Map<sessionId, { ws, uid, role, entry }>

  function getRoomEntries(projectId) {
    const room = rooms.get(projectId);
    if (!room) return [];
    const list = [];
    for (const rec of room.values()) {
      list.push(rec.entry);
    }
    return list;
  }

  function broadcastPeers(projectId) {
    const room = rooms.get(projectId);
    if (!room) return;
    const peers = getRoomEntries(projectId);
    const peerCount = peers.length;
    for (const rec of room.values()) {
      const otherPeerCount = Math.max(0, peerCount - 1);
      safeSend(rec.ws, {
        type: "cloud-presence-peers",
        projectId,
        peerCount,
        otherPeerCount,
        peers
      });
    }
  }

  function leaveRoom(ws) {
    if (!ws || !ws._presenceRoom || !ws._presenceSessionId) return;
    const projectId = ws._presenceRoom;
    const sessionId = ws._presenceSessionId;
    ws._presenceRoom = null;
    ws._presenceSessionId = null;
    ws._presenceUid = null;

    const room = rooms.get(projectId);
    if (!room) return;
    const existing = room.get(sessionId);
    if (existing && existing.ws === ws) {
      room.delete(sessionId);
    }
    if (room.size === 0) {
      rooms.delete(projectId);
    } else {
      broadcastPeers(projectId);
    }
  }

  async function joinRoom({ ws, projectId, sessionId, idToken, profile = {} }) {
    if (!ws) return { ok: false, reason: "Conexão inválida." };
    if (!isValidPresenceId(projectId) || !isValidPresenceId(sessionId)) {
      safeSend(ws, { type: "cloud-presence-error", reason: "Identificador de projeto ou sessão inválido." });
      return { ok: false, reason: "Invalid IDs" };
    }
    if (typeof verifyMembership !== "function") {
      safeSend(ws, { type: "cloud-presence-error", reason: "Verificador de acesso indisponível." });
      return { ok: false, reason: "No verifier" };
    }

    let authResult;
    try {
      authResult = await verifyMembership({ projectId, idToken });
    } catch (_) {
      authResult = { ok: false, reason: "Falha ao validar sessão." };
    }

    if (!authResult || !authResult.ok || !isValidPresenceId(authResult.uid)) {
      safeSend(ws, {
        type: "cloud-presence-error",
        reason: authResult?.reason || "Sem permissão para presença neste projeto."
      });
      return { ok: false, reason: authResult?.reason || "Forbidden" };
    }

    // Socket may have closed while awaiting async verification
    if (ws.readyState !== 1) return { ok: false, reason: "Closed" };

    // Cleanly leave any prior room on this socket
    if (ws._presenceRoom) leaveRoom(ws);

    const entry = sanitizePresencePayload(profile, {
      uid: authResult.uid,
      sessionId,
      nowMs: now()
    });

    if (!rooms.has(projectId)) rooms.set(projectId, new Map());
    const room = rooms.get(projectId);

    // Replace stale socket if same sessionId reconnects
    room.set(sessionId, {
      ws,
      uid: authResult.uid,
      role: authResult.role || "editor",
      entry
    });

    ws._presenceRoom = projectId;
    ws._presenceSessionId = sessionId;
    ws._presenceUid = authResult.uid;
    ws._presenceRate = { windowStart: now(), count: 0 };

    const peers = getRoomEntries(projectId);
    const peerCount = peers.length;
    const otherPeerCount = Math.max(0, peerCount - 1);

    safeSend(ws, {
      type: "cloud-presence-joined",
      projectId,
      sessionId,
      peerCount,
      otherPeerCount,
      peers
    });

    // Notify everyone else in the room about the new collaborator
    if (otherPeerCount > 0) {
      for (const rec of room.values()) {
        if (rec.ws === ws) continue;
        safeSend(rec.ws, {
          type: "cloud-presence-peers",
          projectId,
          peerCount,
          otherPeerCount,
          peers
        });
      }
    }

    return { ok: true, projectId, sessionId, peerCount, otherPeerCount };
  }

  function updatePresence({ ws, payload = {} }) {
    if (!ws || !ws._presenceRoom || !ws._presenceSessionId || !ws._presenceUid) {
      return { ok: false, reason: "Not joined" };
    }

    // Per-socket sliding 1-second rate limiter
    const currentMs = now();
    const rate = ws._presenceRate || { windowStart: currentMs, count: 0 };
    if (currentMs - rate.windowStart >= 1000) {
      rate.windowStart = currentMs;
      rate.count = 0;
    }
    rate.count += 1;
    ws._presenceRate = rate;
    if (rate.count > maxRatePerSec) {
      return { ok: false, reason: "Rate limited" };
    }

    // Guard against oversized payloads
    try {
      if (JSON.stringify(payload).length > MAX_PAYLOAD_BYTES) {
        return { ok: false, reason: "Payload too large" };
      }
    } catch (_) {
      return { ok: false, reason: "Invalid payload" };
    }

    const projectId = ws._presenceRoom;
    const sessionId = ws._presenceSessionId;
    const room = rooms.get(projectId);
    if (!room) return { ok: false, reason: "Room missing" };
    const rec = room.get(sessionId);
    if (!rec || rec.ws !== ws) return { ok: false, reason: "Session mismatch" };

    rec.entry = sanitizePresencePayload(
      { ...rec.entry, ...payload },
      { uid: ws._presenceUid, sessionId, nowMs: currentMs }
    );

    // Zero-peer idle guard: do not broadcast when user is alone in the room
    if (room.size <= 1) {
      return { ok: true, broadcasted: 0 };
    }

    let broadcasted = 0;
    for (const other of room.values()) {
      if (other.ws === ws) continue;
      safeSend(other.ws, {
        type: "cloud-presence-delta",
        projectId,
        entry: rec.entry
      });
      broadcasted += 1;
    }

    return { ok: true, broadcasted };
  }

  function getStats() {
    let totalPeers = 0;
    for (const r of rooms.values()) totalPeers += r.size;
    return { roomCount: rooms.size, totalPeers };
  }

  return {
    joinRoom,
    updatePresence,
    leaveRoom,
    getStats
  };
}

module.exports = {
  isValidPresenceId,
  sanitizePresencePayload,
  decodeJwtUidUnsafe,
  createPresenceHub
};
