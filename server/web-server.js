/**
 * STAGE//OS — Unified Web & Collaboration Server (Node.js)
 * Serves the STAGE//OS SPA from /src and multiplexes the WebSocket collaboration
 * engine on the same HTTP server (default 0.0.0.0:3000).
 */
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const { createAccessStore } = require("../electron/access");
const { createPresenceHub, isValidPresenceId, decodeJwtUidUnsafe } = require("./presence-relay");
const { proxyShotgunRequest, parseUploadedSpreadsheet } = require("./shotgun-proxy");
const { getSecurityHeaders, createRateLimiter, serveCompressedStatic } = require("./http-hardening");

const ROOT_DIR = path.resolve(__dirname, "..");
const DEFAULT_SRC_DIR = path.join(ROOT_DIR, "src");
const DEFAULT_ASSETS_DIR = path.join(ROOT_DIR, "assets");
const DEFAULT_FIREBASE_CONFIG_PATH = path.join(ROOT_DIR, "firebase-applet-config.json");

function loadFirebaseConfig(configPath = DEFAULT_FIREBASE_CONFIG_PATH) {
  try {
    if (!fs.existsSync(configPath)) return null;
    const raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
    if (raw && typeof raw.projectId === "string" && raw.projectId) {
      return {
        projectId: raw.projectId,
        databaseId: raw.firestoreDatabaseId || "(default)"
      };
    }
  } catch (_) {}
  return null;
}

function createFirebaseMembershipVerifier(fbConfig) {
  return async function verifySharedProjectMembership({ projectId, idToken }) {
    if (!fbConfig || !fbConfig.projectId) {
      return { ok: false, reason: "Firebase não configurado no servidor." };
    }
    if (!isValidPresenceId(projectId)) {
      return { ok: false, reason: "ID de projeto inválido." };
    }
    if (typeof idToken !== "string" || idToken.length < 20 || idToken.length > 8192) {
      return { ok: false, reason: "Token de autenticação ausente." };
    }
    const uid = decodeJwtUidUnsafe(idToken);
    if (!uid) {
      return { ok: false, reason: "Token de autenticação inválido ou expirado." };
    }

    // Hardcoded Google Firestore REST API host (zero SSRF surface).
    // Firestore verifies the Firebase ID token signature/expiry AND enforces firestore.rules allow get on members/{uid}.
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(fbConfig.projectId)}/databases/${encodeURIComponent(fbConfig.databaseId)}/documents/sharedProjects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(uid)}`;
    try {
      const resp = await fetch(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${idToken}`,
          Accept: "application/json"
        }
      });
      if (!resp.ok) {
        return { ok: false, reason: "Você não tem permissão neste projeto compartilhado." };
      }
      const doc = await resp.json().catch(() => ({}));
      const role = doc?.fields?.role?.stringValue || "editor";
      return { ok: true, uid, role };
    } catch (_) {
      return { ok: false, reason: "Falha temporária ao verificar permissão no Firebase." };
    }
  };
}

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    ...getSecurityHeaders({ isHtml: false }),
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let aborted = false;
    req.on("data", (chunk) => {
      if (aborted) return;
      total += chunk.length;
      if (total > maxBytes) {
        aborted = true;
        reject(Object.assign(new Error("Payload excede o tamanho máximo permitido."), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (aborted) return;
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (_) {
        reject(Object.assign(new Error("JSON inválido."), { statusCode: 400 }));
      }
    });
    req.on("error", () => {
      if (!aborted) reject(Object.assign(new Error("Erro ao ler corpo da requisição."), { statusCode: 400 }));
    });
  });
}

function resolveSafePath(baseDir, relPath) {
  const cleanRel = String(relPath || "/")
    .split("?")[0]
    .replace(/\\/g, "/")
    .replace(/\0/g, "");
  if (cleanRel.split("/").some((seg) => seg === "..")) {
    return null;
  }
  const normalized = path.posix.normalize(cleanRel);
  const stripped = normalized.replace(/^\/+/, "");
  const fullPath = path.resolve(baseDir, stripped);
  if (fullPath !== baseDir && !fullPath.startsWith(baseDir + path.sep)) {
    return null;
  }
  return fullPath;
}

function createWebServer({
  port = Number(process.env.PORT) || 3000,
  host = "0.0.0.0",
  defaultRoom = process.env.STAGEOS_ROOM || "sala-producao",
  password = process.env.STAGEOS_PASSWORD || "",
  allowOpen = process.env.STAGEOS_ALLOW_OPEN === "1",
  hostToken = process.env.STAGEOS_HOST_TOKEN || crypto.randomBytes(16).toString("hex"),
  participantToken = process.env.STAGEOS_TOKEN || crypto.randomBytes(16).toString("hex"),
  srcDir = DEFAULT_SRC_DIR,
  assetsDir = DEFAULT_ASSETS_DIR,
  dataDir = path.join(os.tmpdir(), "stageos-web-data"),
  verifyPresenceMembership = null,
  silent = false
} = {}) {
  const cleanRoom = String(defaultRoom || "sala-producao").trim() || "sala-producao";
  const cleanHostToken = String(hostToken || "").trim();
  const cleanParticipantToken = String(participantToken || "").trim();
  const roomPassword = String(password || "");
  const access = createAccessStore(dataDir);
  const fbConfig = loadFirebaseConfig();
  const presenceHub = createPresenceHub({
    verifyMembership: typeof verifyPresenceMembership === "function"
      ? verifyPresenceMembership
      : createFirebaseMembershipVerifier(fbConfig)
  });

  const rooms = new Map(); // roomId -> Set<WebSocket>
  const roomStates = new Map(); // roomId -> { projects, activeProjectId }
  const apiRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 60 });

  function validateToken(token) {
    const t = String(token || "").trim();
    if (!t) return null;
    if (t === cleanHostToken) return { isHost: true };
    if (t === cleanParticipantToken) return { isHost: false };
    return null;
  }

  function broadcastRoom(roomId, data, sender) {
    const set = rooms.get(roomId);
    if (!set) return;
    const raw = JSON.stringify(data);
    for (const client of set) {
      if (client !== sender && client.readyState === 1) {
        client.send(raw);
      }
    }
  }

  let actualPort = port;

  const httpServer = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    } catch (_) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname || "/");
    } catch (_) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }

    const method = String(req.method || "GET").toUpperCase();

    if (pathname === "/api/health") {
      return sendJson(res, 200, {
        ok: true,
        service: "STAGE//OS",
        mode: "web",
        room: cleanRoom,
        port: actualPort,
        clients: wss.clients.size,
        presence: presenceHub.getStats()
      });
    }

    if (pathname === "/api/session") {
      return sendJson(res, 200, {
        authenticated: false,
        offline: true,
        room: cleanRoom,
        mode: "cloud"
      });
    }

    if (pathname === "/api/logout") {
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === "/api/shotgun/request") {
      if (method !== "POST") {
        return sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
      }
      const clientIp = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "local").split(",")[0].trim();
      const limit = apiRateLimiter.check(`shotgun:${clientIp}`);
      if (!limit.allowed) {
        return sendJson(
          res,
          429,
          { ok: false, status: 429, data: null, error: "Muitas requisições à Shotgun. Aguarde alguns segundos e tente novamente." },
          { "Retry-After": String(limit.retryAfterSec) }
        );
      }
      readJsonBody(req, 16 * 1024)
        .then((body) => proxyShotgunRequest(body))
        .then((result) => sendJson(res, 200, result))
        .catch((err) => sendJson(res, err?.statusCode || 400, { ok: false, status: err?.statusCode || 400, data: null, error: err?.message || "Erro no proxy Shotgun." }));
      return;
    }

    if (pathname === "/api/spreadsheet/parse") {
      if (method !== "POST") {
        return sendJson(res, 405, { ok: false, reason: "Method Not Allowed" });
      }
      const clientIp = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "local").split(",")[0].trim();
      const limit = apiRateLimiter.check(`sheet:${clientIp}`);
      if (!limit.allowed) {
        return sendJson(
          res,
          429,
          { ok: false, reason: "Muitas importações em sequência. Aguarde alguns segundos." },
          { "Retry-After": String(limit.retryAfterSec) }
        );
      }
      readJsonBody(req, 15 * 1024 * 1024)
        .then((body) => {
          const parsed = parseUploadedSpreadsheet(body);
          return sendJson(res, parsed.ok ? 200 : 400, parsed);
        })
        .catch((err) => sendJson(res, err?.statusCode || 400, { ok: false, reason: err?.message || "Erro ao processar planilha." }));
      return;
    }

    if (pathname.startsWith("/files/")) {
      const id = pathname.slice("/files/".length).split("/")[0];
      const attachment = access.getAttachment(id);
      if (!attachment) {
        return sendJson(res, 404, { ok: false, reason: "Arquivo não encontrado." });
      }
      res.writeHead(200, {
        "Content-Type": attachment.meta.mime || "application/octet-stream",
        "Content-Length": attachment.meta.size || 0,
        "Cache-Control": "private, max-age=3600",
        "Content-Disposition": `inline; filename="${String(attachment.meta.name || id).replace(/"/g, "")}"`
      });
      fs.createReadStream(attachment.filePath).pipe(res);
      return;
    }

    if (pathname.startsWith("/api/")) {
      return sendJson(res, 404, { ok: false, reason: "Rota não encontrada." });
    }

    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method Not Allowed");
      return;
    }

    if (pathname === "/favicon.ico") {
      const icoPath = path.join(assetsDir, "icon.ico");
      if (fs.existsSync(icoPath)) {
        return serveCompressedStatic(req, res, icoPath, { cacheControl: "public, max-age=86400" });
      }
      res.writeHead(204);
      res.end();
      return;
    }

    if (pathname.startsWith("/assets/")) {
      const assetPath = resolveSafePath(assetsDir, pathname.slice("/assets/".length));
      if (!assetPath) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Forbidden");
        return;
      }
      if (fs.existsSync(assetPath) && fs.statSync(assetPath).isFile()) {
        return serveCompressedStatic(req, res, assetPath, { cacheControl: "public, max-age=3600" });
      }
    }

    const relPath = pathname === "/" || pathname === "" ? "/index.html" : pathname;
    let fullPath = resolveSafePath(srcDir, relPath);
    if (!fullPath) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    const isFile = fs.existsSync(fullPath) && fs.statSync(fullPath).isFile();
    if (!isFile) {
      // If a missing static asset (js/css/img) was requested, return 404 rather than HTML
      if (/\.(js|mjs|css|map|json|png|jpg|jpeg|svg|webp|ico|woff2?|ttf)$/i.test(relPath)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
      fullPath = path.join(srcDir, "index.html");
    }

    const isHtml = path.extname(fullPath).toLowerCase() === ".html";
    const isSw = relPath === "/sw.js";
    serveCompressedStatic(req, res, fullPath, {
      cacheControl: isHtml || isSw ? "no-store" : "no-cache"
    });
  });

  const wss = new WebSocketServer({ server: httpServer });

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (client.isAlive === false) {
        try { client.terminate(); } catch (_) {}
        continue;
      }
      client.isAlive = false;
      try { client.ping(); } catch (_) {}
    }
  }, 30000);
  if (heartbeat.unref) heartbeat.unref();

  wss.on("close", () => clearInterval(heartbeat));
  httpServer.on("error", (err) => {
    if (!silent) console.warn("[STAGE//OS Web HTTP]", err?.message || err);
  });
  wss.on("error", (err) => {
    if (!silent) console.warn("[STAGE//OS Web WSS]", err?.message || err);
  });

  wss.on("connection", (ws) => {
    ws.isAlive = true;
    ws.on("pong", () => { ws.isAlive = true; });
    ws._room = null;
    ws._peerId = null;
    ws._authenticated = allowOpen;
    ws._isHost = false;

    ws.on("message", (buf) => {
      let msg;
      try { msg = JSON.parse(buf.toString()); } catch (_) { return; }

      // Zero-Firestore-quota ephemeral cloud presence channel (verified via Firebase ID token)
      if (msg.type === "cloud-presence-join") {
        void presenceHub.joinRoom({
          ws,
          projectId: msg.projectId,
          sessionId: msg.sessionId,
          idToken: msg.idToken,
          profile: msg.profile || {}
        });
        return;
      }

      if (msg.type === "cloud-presence-update") {
        presenceHub.updatePresence({ ws, payload: msg.payload || msg });
        return;
      }

      if (msg.type === "cloud-presence-leave") {
        presenceHub.leaveRoom(ws);
        return;
      }

      if (msg.type === "auth") {
        const auth = validateToken(msg.token);
        if (!auth) {
          ws.send(JSON.stringify({ type: "auth-error", reason: "Token inválido." }));
          ws.close(4001, "Authentication failed");
          return;
        }
        ws._authenticated = true;
        ws._isHost = auth.isHost;
        const targetRoom = String(msg.room || "").trim() || cleanRoom;
        ws.send(JSON.stringify({
          type: "auth-ok",
          room: targetRoom,
          isHost: auth.isHost,
          hostToken: auth.isHost ? cleanHostToken : null,
          participantToken: auth.isHost ? cleanParticipantToken : null
        }));
        return;
      }

      if (msg.type === "join") {
        if (!ws._authenticated && msg.token) {
          const auth = validateToken(msg.token);
          if (!auth) {
            ws.send(JSON.stringify({ type: "join-error", reason: "Token inválido." }));
            ws.close(4001, "Authentication failed");
            return;
          }
          ws._authenticated = true;
          ws._isHost = auth.isHost;
        }
        if (!ws._authenticated) {
          ws.send(JSON.stringify({ type: "auth-error", reason: "Token de acesso obrigatório." }));
          ws.close(4001, "Authentication required");
          return;
        }
        if (!ws._isHost && roomPassword && String(msg.password || "") !== roomPassword) {
          ws.send(JSON.stringify({ type: "join-error", reason: "Senha da sala incorreta." }));
          return;
        }

        const rawRoom = String(msg.room || "").trim() || cleanRoom;
        const targetRoom = rawRoom.toLowerCase() === cleanRoom.toLowerCase() ? cleanRoom : rawRoom;
        if (ws._room && rooms.get(ws._room)) rooms.get(ws._room).delete(ws);

        ws._room = targetRoom;
        ws._peerId = msg.senderId || null;
        if (!rooms.has(targetRoom)) rooms.set(targetRoom, new Set());
        rooms.get(targetRoom).add(ws);

        if ((ws._isHost || (allowOpen && msg.isHost)) && msg.state && Array.isArray(msg.state.projects)) {
          roomStates.set(targetRoom, msg.state);
        }

        const cachedState = roomStates.get(targetRoom) || { projects: [], activeProjectId: null };
        ws.send(JSON.stringify({
          type: "join-ok",
          room: targetRoom,
          isHost: ws._isHost,
          state: cachedState
        }));
        broadcastRoom(targetRoom, msg, ws);
        return;
      }

      if (!ws._authenticated || !ws._room) return;

      if (msg.type === "sync-projects" && Array.isArray(msg.projects)) {
        roomStates.set(ws._room, {
          projects: msg.projects,
          activeProjectId: msg.activeProjectId || null
        });
      }

      broadcastRoom(ws._room, msg, ws);
    });

    ws.on("close", () => {
      presenceHub.leaveRoom(ws);
      const set = rooms.get(ws._room);
      if (set) {
        set.delete(ws);
        if (ws._peerId) {
          broadcastRoom(ws._room, { type: "leave", peerId: ws._peerId }, ws);
        }
        if (set.size === 0) rooms.delete(ws._room);
      }
    });
  });

  function start() {
    return new Promise((resolve, reject) => {
      const onError = (err) => {
        httpServer.removeListener("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        httpServer.removeListener("error", onError);
        actualPort = httpServer.address()?.port || port;
        if (!silent) {
          console.log(`[STAGE//OS Web] App rodando em http://${host}:${actualPort}`);
          console.log(`[STAGE//OS Web] WebSocket collab em ws://${host}:${actualPort}/ws (sala: ${cleanRoom})`);
        }
        resolve({
          port: actualPort,
          host,
          room: cleanRoom,
          hostToken: cleanHostToken,
          participantToken: cleanParticipantToken,
          httpServer,
          wss,
          close
        });
      };
      httpServer.once("error", onError);
      httpServer.once("listening", onListening);
      httpServer.listen({ port, host });
    });
  }

  async function close() {
    clearInterval(heartbeat);
    for (const c of wss.clients) {
      try { c.terminate(); } catch (_) {}
    }
    await new Promise((resolve) => wss.close(() => resolve()));
    await new Promise((resolve) => httpServer.close(() => resolve()));
  }

  return {
    httpServer,
    wss,
    start,
    close,
    hostToken: cleanHostToken,
    participantToken: cleanParticipantToken,
    room: cleanRoom
  };
}

module.exports = { createWebServer, resolveSafePath };

if (require.main === module) {
  const srv = createWebServer();
  srv.start().catch((err) => {
    console.error("[STAGE//OS Web] Falha ao iniciar servidor:", err?.message || err);
    process.exit(1);
  });
}
