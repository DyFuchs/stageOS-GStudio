const http = require("http");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

function listenDualStack(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    try {
      server.listen({ port, host: "::", ipv6Only: false });
    } catch (err) {
      server.removeListener("error", onError);
      server.removeListener("listening", onListening);
      reject(err);
    }
  }).catch((err) => {
    if (err && (err.code === "EAFNOSUPPORT" || err.code === "EADDRNOTAVAIL" || err.code === "EINVAL")) {
      return new Promise((resolve, reject) => {
        const onError = (e2) => {
          server.removeListener("listening", onListening);
          reject(e2);
        };
        const onListening = () => {
          server.removeListener("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen({ port, host: "0.0.0.0" });
      });
    }
    throw err;
  });
}

async function startCollabServer({
  port = Number(process.env.PORT) || 8787,
  defaultRoom = process.env.STAGEOS_ROOM || "sala-producao",
  password = process.env.STAGEOS_PASSWORD || "",
  allowOpen = process.env.STAGEOS_ALLOW_OPEN === "1",
  hostToken = process.env.STAGEOS_HOST_TOKEN || crypto.randomBytes(16).toString("hex"),
  participantToken = process.env.STAGEOS_TOKEN || crypto.randomBytes(16).toString("hex"),
  silent = false
} = {}) {
  const cleanDefaultRoom = String(defaultRoom || "sala-producao").trim() || "sala-producao";
  const cleanHostToken = String(hostToken || "").trim();
  const cleanParticipantToken = String(participantToken || "").trim();
  const roomPassword = String(password || "");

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

  const httpServer = http.createServer((_req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.writeHead(200);
    res.end(JSON.stringify({ ok: true, service: "STAGE//OS Collab", room: cleanDefaultRoom }));
  });

  await listenDualStack(httpServer, port);
  const actualPort = httpServer.address()?.port || port;
  const wss = new WebSocketServer({ server: httpServer });

  httpServer.on("error", (err) => {
    if (!silent) console.warn("[STAGE//OS Collab HTTP]", err?.message || err);
  });
  wss.on("error", (err) => {
    if (!silent) console.warn("[STAGE//OS Collab WSS]", err?.message || err);
  });

  wss.on("connection", (ws) => {
    ws._room = null;
    ws._peerId = null;
    ws._authenticated = allowOpen;
    ws._isHost = false;

    ws.on("message", (buf) => {
      let msg;
      try { msg = JSON.parse(buf.toString()); } catch { return; }

      if (msg.type === "auth") {
        const auth = validateToken(msg.token);
        if (!auth) {
          ws.send(JSON.stringify({ type: "auth-error", reason: "Token inválido." }));
          ws.close(4001, "Authentication failed");
          return;
        }
        ws._authenticated = true;
        ws._isHost = auth.isHost;
        const targetRoom = String(msg.room || "").trim() || cleanDefaultRoom;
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

        const rawRoom = String(msg.room || "").trim() || cleanDefaultRoom;
        const targetRoom = rawRoom.toLowerCase() === cleanDefaultRoom.toLowerCase() ? cleanDefaultRoom : rawRoom;
        if (ws._room && rooms.get(ws._room)) rooms.get(ws._room).delete(ws);

        ws._room = targetRoom;
        ws._peerId = msg.senderId || null;
        if (!rooms.has(targetRoom)) rooms.set(targetRoom, new Set());
        rooms.get(targetRoom).add(ws);

        if ((ws._isHost || (allowOpen && msg.isHost)) && msg.state && Array.isArray(msg.state.projects)) {
          roomStates.set(targetRoom, msg.state);
        }

        const cachedState = roomStates.get(targetRoom) || { projects: [], activeProjectId: null };
        ws.send(JSON.stringify({ type: "join-ok", room: targetRoom, isHost: ws._isHost, state: cachedState }));
        broadcastRoom(targetRoom, msg, ws);
        return;
      }

      if (!ws._authenticated || !ws._room) return;

      if (msg.type === "sync-projects" && Array.isArray(msg.projects)) {
        roomStates.set(ws._room, { projects: msg.projects, activeProjectId: msg.activeProjectId || null });
      }

      broadcastRoom(ws._room, msg, ws);
    });

    ws.on("close", () => {
      const set = rooms.get(ws._room);
      if (set) {
        set.delete(ws);
        if (ws._peerId) broadcastRoom(ws._room, { type: "leave", peerId: ws._peerId }, ws);
        if (set.size === 0) rooms.delete(ws._room);
      }
    });
  });

  if (!silent) {
    console.log(`[STAGE//OS Collab] WebSocket rodando em ws://localhost:${actualPort}`);
    console.log(`[STAGE//OS Collab] Sala padrão: ${cleanDefaultRoom}`);
    console.log(`[STAGE//OS Collab] Token Host:         ${cleanHostToken}`);
    console.log(`[STAGE//OS Collab] Token Participante: ${cleanParticipantToken}`);
  }

  async function close() {
    for (const c of wss.clients) {
      try { c.terminate(); } catch {}
    }
    await new Promise((resolve) => wss.close(() => resolve()));
    await new Promise((resolve) => httpServer.close(() => resolve()));
  }

  return {
    port: actualPort,
    room: cleanDefaultRoom,
    hostToken: cleanHostToken,
    participantToken: cleanParticipantToken,
    wss,
    httpServer,
    close
  };
}

module.exports = { startCollabServer };

if (require.main === module) {
  startCollabServer().catch((err) => {
    console.error("[STAGE//OS Collab] Falha ao iniciar:", err?.message || err);
    process.exit(1);
  });
}
