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
const { createAccessStore, serveFile } = require("../electron/access");

const ROOT_DIR = path.resolve(__dirname, "..");
const DEFAULT_SRC_DIR = path.join(ROOT_DIR, "src");
const DEFAULT_ASSETS_DIR = path.join(ROOT_DIR, "assets");

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(data));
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
  silent = false
} = {}) {
  const cleanRoom = String(defaultRoom || "sala-producao").trim() || "sala-producao";
  const cleanHostToken = String(hostToken || "").trim();
  const cleanParticipantToken = String(participantToken || "").trim();
  const roomPassword = String(password || "");
  const access = createAccessStore(dataDir);

  const rooms = new Map(); // roomId -> Set<WebSocket>
  const roomStates = new Map(); // roomId -> { projects, activeProjectId }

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
        clients: wss.clients.size
      });
    }

    if (pathname === "/api/session") {
      return sendJson(res, 200, {
        authenticated: true,
        user: "Produtor",
        room: cleanRoom,
        mode: "web"
      });
    }

    if (pathname === "/api/logout") {
      return sendJson(res, 200, { ok: true });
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
        return serveFile(res, icoPath, { cache: "public, max-age=86400" });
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
        return serveFile(res, assetPath, { cache: "public, max-age=3600" });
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
    const boot = {
      room: cleanRoom,
      wsToken: cleanParticipantToken,
      password: "",
      user: "Produtor",
      serverPort: actualPort,
      external: true
    };

    serveFile(res, fullPath, {
      cache: isHtml ? "no-store" : "no-cache",
      inject: isHtml ? `window.__STAGEOS_BOOT__ = ${JSON.stringify(boot)};` : ""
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
