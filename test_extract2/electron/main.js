const { app, BrowserWindow, ipcMain, dialog, shell } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const http = require("http");
const https = require("https");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const { autoUpdater } = require("electron-updater");

let windows = new Set();
let embeddedWss = null;
let embeddedHttpServer = null;
let embeddedPort = 8787;
let hostConfig = { room: "", password: "", hostToken: "", participantToken: "" };
const rooms = new Map();
let serverOpChain = Promise.resolve();

// Active asset download handle so cancel works cleanly
let activeAssetDownload = null;

// Local Agent HTTP API (for CLI, Hermes Agent, MCP, and Webhooks)
let agentServer = null;
const AGENT_PORT = 4789;
let pendingAgentReqs = new Map();
let agentReqSeq = 1;

function getPrimaryWindow() {
  for (const w of windows) {
    if (!w.isDestroyed()) return w;
  }
  return null;
}

function invokeRendererAgent(action, payload = {}) {
  return new Promise((resolve, reject) => {
    const win = getPrimaryWindow();
    if (!win) return reject(new Error("Nenhuma janela do STAGE//OS aberta."));
    const reqId = `ag-${agentReqSeq++}`;
    const timer = setTimeout(() => {
      pendingAgentReqs.delete(reqId);
      reject(new Error("Timeout aguardando resposta da interface."));
    }, 5000);
    pendingAgentReqs.set(reqId, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
    win.webContents.send("agent:request", { reqId, action, payload });
  });
}

ipcMain.on("agent:response", (_e, { reqId, result }) => {
  const cb = pendingAgentReqs.get(reqId);
  if (cb) {
    pendingAgentReqs.delete(reqId);
    cb(result);
  }
});

function startAgentHttpServer() {
  if (agentServer) return;
  agentServer = http.createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "http://127.0.0.1");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }

    let body = "";
    req.on("data", chunk => { body += chunk; if (body.length > 2e6) req.destroy(); });
    req.on("end", async () => {
      try {
        const parsed = body ? JSON.parse(body) : {};
        const urlObj = new URL(req.url, `http://127.0.0.1:${AGENT_PORT}`);
        const route = urlObj.pathname;

        let action = null;
        if (req.method === "GET" && route === "/health") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, app: "STAGE//OS", version: app.getVersion(), port: AGENT_PORT }));
          return;
        }
        if (req.method === "GET" && route === "/state") action = "get_state";
        else if (req.method === "GET" && route === "/summary") action = "get_summary";
        else if (req.method === "POST" && route === "/action") action = parsed.action;

        if (!action) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Rota não encontrada. Use GET /health, GET /summary, GET /state ou POST /action." }));
          return;
        }

        const result = await invokeRendererAgent(action, parsed.payload || parsed);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: err?.message || "Erro interno" }));
      }
    });
  });

  agentServer.listen(AGENT_PORT, "127.0.0.1", () => {
    console.log(`[STAGE//OS Agent API] http://127.0.0.1:${AGENT_PORT}`);
  });
  agentServer.on("error", (e) => console.warn("[Agent API]", e.message));
}

function getLocalIPs() {
  const ips = [];
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === "IPv4" && !net.internal) ips.push(net.address);
    }
  }
  return ips;
}

function broadcastRoom(roomId, data, sender) {
  const r = rooms.get(roomId);
  if (!r) return;
  const raw = JSON.stringify(data);
  for (const client of r.clients) {
    if (client !== sender && client.readyState === 1) client.send(raw);
  }
}

function listenHttpOnPort(server, port) {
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

function startEmbeddedServer(opts = {}) {
  const run = () => _startEmbeddedServerImpl(opts);
  serverOpChain = serverOpChain.then(run, run);
  return serverOpChain;
}

async function _startEmbeddedServerImpl({ port = 8787, room = "sala-producao", password = "", initialState = null } = {}) {
  await _stopEmbeddedServerImpl();

  const cleanRoom = String(room || "sala-producao").trim() || "sala-producao";
  const basePort = Number(port) || 8787;
  const serverTokens = new Map(); // Scoped to THIS server instance so races can never wipe active tokens

  function generateToken(roomId, isHost = false) {
    const token = crypto.randomBytes(12).toString("hex");
    serverTokens.set(token, { roomId, createdAt: Date.now(), isHost });
    return token;
  }

  function validateToken(token, roomId) {
    const cleanTok = String(token || "").trim();
    if (!cleanTok) return false;
    const record = serverTokens.get(cleanTok);
    if (!record) return false;
    const reqRoom = String(roomId || "").trim();
    if (reqRoom && record.roomId.toLowerCase() !== reqRoom.toLowerCase()) return false;
    return record;
  }

  let httpServer = null;
  let boundPort = basePort;
  let lastErr = null;

  for (let offset = 0; offset <= 10; offset++) {
    const candidatePort = basePort + offset;
    const srv = http.createServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, service: "STAGE//OS Collab", room: cleanRoom, port: candidatePort }));
    });
    try {
      await listenHttpOnPort(srv, candidatePort);
      httpServer = srv;
      boundPort = candidatePort;
      break;
    } catch (err) {
      lastErr = err;
      try { srv.close(); } catch {}
      if (err?.code !== "EADDRINUSE") break;
    }
  }

  if (!httpServer) {
    return {
      ok: false,
      message: lastErr?.code === "EADDRINUSE"
        ? `Portas ${basePort}–${basePort + 10} em uso. Feche outras instâncias do servidor e tente novamente.`
        : (lastErr?.message || "Não foi possível iniciar o servidor na porta.")
    };
  }

  try {
    const hostToken = generateToken(cleanRoom, true);
    const participantToken = generateToken(cleanRoom, false);

    const wss = new WebSocketServer({ server: httpServer });
    httpServer.on("error", (err) => console.warn("[Collab HTTP]", err?.message || err));
    wss.on("error", (err) => console.warn("[Collab WSS]", err?.message || err));

    hostConfig = { room: cleanRoom, password: String(password || ""), hostToken, participantToken };
    rooms.set(cleanRoom, {
      password: hostConfig.password,
      clients: new Set(),
      state: initialState || null
    });

    wss.on("connection", (ws) => {
      ws._room = null;
      ws._peerId = null;
      ws._authenticated = false;
      ws._isHost = false;

      ws.on("message", (buf) => {
        let msg;
        try { msg = JSON.parse(buf.toString()); } catch { return; }

        if (msg.type === "auth") {
          const reqRoom = String(msg.room || "").trim() || cleanRoom;
          const record = validateToken(msg.token, reqRoom);
          if (!record) {
            ws.send(JSON.stringify({ type: "auth-error", reason: "Token inválido ou expirado." }));
            ws.close(4001, "Authentication failed");
            return;
          }
          ws._authenticated = true;
          ws._isHost = record.isHost;
          ws.send(JSON.stringify({
            type: "auth-ok",
            room: record.roomId,
            isHost: record.isHost,
            hostToken: record.isHost ? hostToken : null,
            participantToken: record.isHost ? participantToken : null
          }));
          return;
        }

        // Allow direct join if client supplied a valid token inside join
        if (!ws._authenticated && msg.type === "join") {
          if (msg.token) {
            const reqRoom = String(msg.room || "").trim() || cleanRoom;
            const record = validateToken(msg.token, reqRoom);
            if (!record) {
              ws.send(JSON.stringify({ type: "join-error", reason: "Token inválido ou expirado." }));
              ws.close(4001, "Authentication failed");
              return;
            }
            ws._authenticated = true;
            ws._isHost = record.isHost;
          } else {
            ws.send(JSON.stringify({ type: "join-error", reason: "Token de acesso obrigatório. Peça o token ao Host." }));
            ws.close(4001, "Authentication required");
            return;
          }
        }

        if (!ws._authenticated) {
          ws.send(JSON.stringify({ type: "auth-error", reason: "Autenticação necessária." }));
          ws.close(4001, "Authentication required");
          return;
        }

        if (msg.type === "join") {
          const reqRoom = String(msg.room || "").trim() || cleanRoom;
          const targetRoom = reqRoom.toLowerCase() === cleanRoom.toLowerCase() ? cleanRoom : reqRoom;
          const givenPass = String(msg.password || "");
          const r = rooms.get(targetRoom);

          if (!r) {
            ws.send(JSON.stringify({ type: "join-error", reason: `Sala "${reqRoom}" não encontrada neste host.` }));
            return;
          }
          if (!ws._isHost && r.password && r.password !== givenPass) {
            ws.send(JSON.stringify({ type: "join-error", reason: "Senha incorreta para esta sala." }));
            return;
          }

          if (ws._room && rooms.get(ws._room)) rooms.get(ws._room).clients.delete(ws);
          ws._room = targetRoom;
          ws._peerId = msg.senderId || null;
          r.clients.add(ws);

          if (ws._isHost && msg.state && Array.isArray(msg.state.projects)) {
            r.state = msg.state;
          }

          ws.send(JSON.stringify({
            type: "join-ok",
            room: targetRoom,
            isHost: ws._isHost,
            state: r.state || { projects: [], activeProjectId: null }
          }));

          broadcastRoom(targetRoom, msg, ws);
          return;
        }

        if (!ws._room) return;
        const r = rooms.get(ws._room);
        if (!r) return;

        if (msg.type === "sync-projects" && Array.isArray(msg.projects)) {
          r.state = { projects: msg.projects, activeProjectId: msg.activeProjectId || null };
        }
        broadcastRoom(ws._room, msg, ws);
      });

      ws.on("close", () => {
        if (!ws._room) return;
        const r = rooms.get(ws._room);
        if (r) {
          r.clients.delete(ws);
          if (ws._peerId) broadcastRoom(ws._room, { type: "leave", peerId: ws._peerId }, ws);
        }
      });
    });

    embeddedHttpServer = httpServer;
    embeddedWss = wss;
    embeddedPort = boundPort;
    return {
      ok: true,
      port: boundPort,
      room: hostConfig.room,
      hasPassword: !!hostConfig.password,
      ips: getLocalIPs(),
      hostToken,
      participantToken
    };
  } catch (err) {
    try { httpServer.close(); } catch {}
    serverTokens.clear();
    rooms.clear();
    return { ok: false, message: err?.message || "Não foi possível iniciar o servidor na porta." };
  }
}

function stopEmbeddedServer() {
  serverOpChain = serverOpChain.then(_stopEmbeddedServerImpl, _stopEmbeddedServerImpl);
  return serverOpChain;
}

async function _stopEmbeddedServerImpl() {
  const wss = embeddedWss;
  const httpSrv = embeddedHttpServer;
  embeddedWss = null;
  embeddedHttpServer = null;
  rooms.clear();
  hostConfig = { room: "", password: "", hostToken: "", participantToken: "" };

  if (wss) {
    try {
      for (const client of wss.clients) {
        try { client.terminate(); } catch {}
      }
      await new Promise((resolve) => {
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        setTimeout(finish, 1200);
        try { wss.close(finish); } catch { finish(); }
      });
    } catch {}
  }

  if (httpSrv) {
    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      setTimeout(finish, 1200);
      try { httpSrv.close(finish); } catch { finish(); }
    });
  }

  return { ok: true };
}

function createWindow(query = {}) {
  const isMac = process.platform === "darwin";
  const win = new BrowserWindow({
    width: query.peer ? 1140 : 1380,
    height: query.peer ? 800 : 880,
    minWidth: 760,
    minHeight: 540,
    backgroundColor: "#08090e",
    titleBarStyle: isMac ? "hiddenInset" : "default",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  win.loadFile(path.join(__dirname, "..", "src", "index.html"), { query });
  windows.add(win);
  win.on("closed", () => windows.delete(win));
  return win;
}

function broadcastUpdater(channel, payload) {
  for (const w of windows) {
    if (!w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

function normalizeReleaseNotes(notes) {
  if (!notes) return "";
  if (typeof notes === "string") return notes;
  if (Array.isArray(notes)) {
    return notes.map(n => (typeof n === "string" ? n : (n?.note || ""))).filter(Boolean).join("\n\n");
  }
  return String(notes);
}

function setupAutoUpdater() {
  // STRICT RULE: Never download or install automatically without explicit user choice
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;

  autoUpdater.on("checking-for-update", () => {
    broadcastUpdater("updater:status", {
      state: "checking",
      message: "Verificando atualizações no GitHub..."
    });
  });

  autoUpdater.on("update-available", (info) => {
    broadcastUpdater("updater:status", {
      state: "available",
      version: info?.version || "",
      releaseDate: info?.releaseDate || "",
      releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
      message: `Nova versão v${info?.version || "?"} disponível! Clique para ver detalhes e baixar.`
    });
  });

  autoUpdater.on("update-not-available", (info) => {
    broadcastUpdater("updater:status", {
      state: "up-to-date",
      version: info?.version || app.getVersion(),
      message: `Você já está na versão mais recente (v${app.getVersion()}).`
    });
  });

  autoUpdater.on("download-progress", (p) => {
    const pct = Math.round(p?.percent || 0);
    broadcastUpdater("updater:status", {
      state: "downloading",
      percent: pct,
      bytesPerSecond: p?.bytesPerSecond || 0,
      transferred: p?.transferred || 0,
      total: p?.total || 0,
      message: `Baixando atualização: ${pct}%`
    });
  });

  autoUpdater.on("update-downloaded", (info) => {
    broadcastUpdater("updater:status", {
      state: "downloaded",
      version: info?.version || "",
      releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
      message: `Versão v${info?.version || "?"} baixada e pronta para instalar.`
    });
  });

  autoUpdater.on("error", (err) => {
    broadcastUpdater("updater:status", {
      state: "error",
      message: app.isPackaged
        ? `Erro ao verificar atualização: ${err?.message || "falha de rede"}`
        : "Modo desenvolvimento: gere o instalador (.exe/.dmg) e publique uma Release no GitHub para ativar o auto-updater."
    });
  });
}

app.whenReady().then(() => {
  setupAutoUpdater();
  startAgentHttpServer();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  stopEmbeddedServer().catch(() => {});
  if (agentServer) { try { agentServer.close(); } catch {} agentServer = null; }
  if (process.platform !== "darwin") app.quit();
});

ipcMain.handle("app:getInfo", () => ({
  version: app.getVersion(),
  platform: process.platform,
  isPackaged: app.isPackaged,
  serverRunning: !!embeddedWss,
  serverPort: embeddedPort,
  hostRoom: hostConfig.room,
  hasPassword: !!hostConfig.password,
  hostToken: hostConfig.hostToken || "",
  participantToken: hostConfig.participantToken || "",
  agentApiUrl: `http://127.0.0.1:${AGENT_PORT}`,
  localIPs: getLocalIPs()
}));

ipcMain.handle("collab:startHost", (_e, opts) => startEmbeddedServer(opts || {}));
ipcMain.handle("collab:stopHost", () => stopEmbeddedServer());

ipcMain.handle("updater:check", async () => {
  if (!app.isPackaged) {
    const msg = "Modo desenvolvimento: builds empacotadas verificam automaticamente em DyFuchs/stageOS.";
    broadcastUpdater("updater:status", { state: "dev", message: msg });
    return { ok: false, dev: true, message: msg };
  }
  try {
    const res = await autoUpdater.checkForUpdates();
    return {
      ok: true,
      currentVersion: app.getVersion(),
      version: res?.updateInfo?.version || app.getVersion(),
      releaseNotes: normalizeReleaseNotes(res?.updateInfo?.releaseNotes)
    };
  } catch (err) {
    return { ok: false, message: err?.message || "Erro ao consultar GitHub." };
  }
});

ipcMain.handle("updater:download", async () => {
  if (!app.isPackaged) return { ok: false, message: "Download via auto-updater requer build empacotada." };
  try {
    await autoUpdater.downloadUpdate();
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err?.message || "Erro ao baixar atualização." };
  }
});

ipcMain.handle("updater:install", () => {
  autoUpdater.quitAndInstall(false, true);
  return { ok: true };
});

ipcMain.handle("updater:setInstallOnQuit", (_e, enabled) => {
  autoUpdater.autoInstallOnAppQuit = Boolean(enabled);
  return { ok: true, enabled: autoUpdater.autoInstallOnAppQuit };
});

ipcMain.handle("app:restart", () => {
  app.relaunch();
  app.exit(0);
});

ipcMain.handle("window:setMode", (event, mode) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  if (mode === "fullscreen") win.setFullScreen(true);
  else if (mode === "compact") { win.setFullScreen(false); win.setSize(960, 680, true); }
  else { win.setFullScreen(false); win.setSize(1380, 880, true); }
});

ipcMain.handle("app:openNewWindow", (_e, peerFlag) => {
  createWindow(peerFlag ? { peer: String(Date.now()).slice(-4), clean: "1" } : {});
  return true;
});

ipcMain.handle("app:openExternal", async (_event, url) => {
  if (typeof url === "string" && /^https?:\/\//i.test(url)) {
    await shell.openExternal(url);
    return true;
  }
  return false;
});

ipcMain.handle("db:export", async (event, jsonText) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: "Exportar Banco de Dados STAGE//OS",
    defaultPath: `stageos_backup_${new Date().toISOString().slice(0, 10)}.json`,
    filters: [{ name: "JSON", extensions: ["json"] }]
  });
  if (canceled || !filePath) return { ok: false };
  fs.writeFileSync(filePath, jsonText, "utf-8");
  return { ok: true, filePath };
});

ipcMain.handle("db:import", async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: "Importar Banco de Dados STAGE//OS",
    properties: ["openFile"],
    filters: [{ name: "JSON", extensions: ["json"] }]
  });
  if (canceled || !filePaths?.length) return { ok: false };
  return { ok: true, content: fs.readFileSync(filePaths[0], "utf-8") };
});

ipcMain.handle("file:saveTxt", async (event, { filename, text }) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: "Exportar Anotações (.txt)",
    defaultPath: filename || `anotacoes_${new Date().toISOString().slice(0, 10)}.txt`,
    filters: [{ name: "Arquivo de Texto", extensions: ["txt"] }]
  });
  if (canceled || !filePath) return { ok: false };
  fs.writeFileSync(filePath, text, "utf-8");
  return { ok: true, filePath };
});

// ==================== ROTATING LOCAL AUTO-BACKUPS ====================
function getBackupsDir() {
  const dir = path.join(app.getPath("userData"), "backups");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

ipcMain.handle("backup:save", async (_event, payload = {}) => {
  try {
    const jsonText = typeof payload === "string" ? payload : String(payload.jsonText || "");
    const maxBackups = Math.max(1, Math.min(50, Number(payload.maxBackups) || 10));
    if (!jsonText) return { ok: false, message: "Conteúdo vazio para backup." };
    const dir = getBackupsDir();
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const filename = `stageos_backup_${stamp}.json`;
    const filePath = path.join(dir, filename);
    fs.writeFileSync(filePath, jsonText, "utf-8");

    // Prune oldest beyond maxBackups
    const files = fs.readdirSync(dir)
      .filter(f => f.endsWith(".json"))
      .map(f => ({ f, mtime: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    for (let i = maxBackups; i < files.length; i++) {
      try { fs.unlinkSync(path.join(dir, files[i].f)); } catch {}
    }

    return { ok: true, filename, filePath, createdAt: Date.now() };
  } catch (err) {
    return { ok: false, message: err?.message || "Erro ao salvar backup local." };
  }
});

ipcMain.handle("backup:list", async () => {
  try {
    const dir = getBackupsDir();
    const backups = fs.readdirSync(dir)
      .filter(f => f.endsWith(".json"))
      .map(f => {
        const st = fs.statSync(path.join(dir, f));
        return { filename: f, size: st.size, mtime: st.mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
    return { ok: true, backups, dir };
  } catch (err) {
    return { ok: false, backups: [], message: err?.message || "Erro ao listar backups." };
  }
});

ipcMain.handle("backup:restore", async (_event, filename) => {
  try {
    const safeName = path.basename(String(filename || ""));
    if (!safeName || !safeName.endsWith(".json")) return { ok: false, message: "Arquivo de backup inválido." };
    const filePath = path.join(getBackupsDir(), safeName);
    if (!fs.existsSync(filePath)) return { ok: false, message: "Backup não encontrado." };
    const content = fs.readFileSync(filePath, "utf-8");
    return { ok: true, filename: safeName, content };
  } catch (err) {
    return { ok: false, message: err?.message || "Erro ao restaurar backup." };
  }
});

// ==================== PDF REPORT EXPORT ====================
ipcMain.handle("app:exportPdf", async (event, { htmlContent = "", suggestedName = "relatorio_stageos.pdf" } = {}) => {
  const parentWin = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePath } = await dialog.showSaveDialog(parentWin, {
    title: "Exportar Relatório PDF — STAGE//OS",
    defaultPath: suggestedName.endsWith(".pdf") ? suggestedName : `${suggestedName}.pdf`,
    filters: [{ name: "Documento PDF", extensions: ["pdf"] }]
  });
  if (canceled || !filePath) return { ok: false, canceled: true };

  let printWin = null;
  try {
    printWin = new BrowserWindow({
      show: false,
      width: 1024,
      height: 1200,
      webPreferences: { contextIsolation: true, nodeIntegration: false }
    });
    const fullHtml = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 28px; font-size: 12.5px; line-height: 1.5; }
      h1, h2, h3 { color: #0f172a; margin: 0 0 8px; }
      table { width: 100%; border-collapse: collapse; margin: 10px 0 18px; font-size: 11.5px; }
      th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
      th { background: #f1f5f9; font-weight: 700; }
      .num { text-align: right; font-variant-numeric: tabular-nums; }
      .c-pos { color: #15803d; font-weight: 700; }
      .c-neg { color: #b91c1c; font-weight: 700; }
      .kpi-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 12px 0 18px; }
      .kpi-box { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 12px; background: #f8fafc; }
      .muted { color: #64748b; font-size: 11px; }
    </style></head><body>${htmlContent}</body></html>`;
    await printWin.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(fullHtml));
    const pdfBuf = await printWin.webContents.printToPDF({
      printBackground: true,
      pageSize: "A4",
      margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 }
    });
    fs.writeFileSync(filePath, pdfBuf);
    return { ok: true, filePath };
  } catch (err) {
    return { ok: false, message: err?.message || "Erro ao gerar PDF." };
  } finally {
    if (printWin && !printWin.isDestroyed()) {
      try { printWin.destroy(); } catch {}
    }
  }
});

// ==================== SHOTGUN SMARTBOARD HTTPS PROXY (NO CORS) ====================
const SHOTGUN_BASE_URL = "https://smartboard-api.shotgun.live";

function httpsJsonRequest(fullUrl, { method = "GET", headers = {}, body = null } = {}) {
  return new Promise((resolve) => {
    try {
      const u = new URL(fullUrl);
      const req = https.request({
        hostname: u.hostname,
        port: u.port || 443,
        path: u.pathname + u.search,
        method: String(method || "GET").toUpperCase(),
        headers: {
          "Accept": "application/json",
          "User-Agent": "STAGE-OS/1.6",
          ...headers
        },
        timeout: 15000
      }, (res) => {
        const chunks = [];
        res.on("data", c => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf-8");
          let data = null;
          try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
          const ok = res.statusCode >= 200 && res.statusCode < 300;
          resolve({
            ok,
            status: res.statusCode || 0,
            data,
            error: ok ? null : (typeof data === "object" && data?.message ? data.message : `HTTP ${res.statusCode}`)
          });
        });
      });
      req.on("timeout", () => { req.destroy(); resolve({ ok: false, status: 408, data: null, error: "Timeout na API Shotgun." }); });
      req.on("error", (err) => resolve({ ok: false, status: 0, data: null, error: err?.message || "Erro de rede Shotgun." }));
      if (body) req.write(typeof body === "string" ? body : JSON.stringify(body));
      req.end();
    } catch (err) {
      resolve({ ok: false, status: 0, data: null, error: err?.message || "URL Shotgun inválida." });
    }
  });
}

ipcMain.handle("shotgun:request", async (_event, { path: reqPath = "", method = "GET", query = {}, apiKey = "" } = {}) => {
  const cleanPath = String(reqPath || "").trim();
  if (!cleanPath.startsWith("/")) {
    return { ok: false, status: 400, data: null, error: "Caminho da API Shotgun deve iniciar com '/'." };
  }
  const url = new URL(cleanPath, SHOTGUN_BASE_URL);
  if (url.origin !== SHOTGUN_BASE_URL) {
    return { ok: false, status: 400, data: null, error: "Host não permitido." };
  }
  const key = String(apiKey || "").trim();
  if (query && typeof query === "object") {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    }
  }
  if (key && !url.searchParams.has("key")) {
    url.searchParams.set("key", key);
  }
  const headers = key ? { Authorization: `Bearer ${key}` } : {};
  return httpsJsonRequest(url.toString(), { method, headers });
});

// ==================== LOCAL FILES PICKER, READER & CHAT ATTACHMENT SAVE ====================
const TEXT_EXT_RE = /\.(txt|csv|tsv|json|md|markdown|xml|html|htm|log|js|ts|css|yml|yaml|ini|sql)$/i;
const IMAGE_MIME_MAP = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml"
};

function guessMime(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (IMAGE_MIME_MAP[ext]) return IMAGE_MIME_MAP[ext];
  if (ext === ".pdf") return "application/pdf";
  if (ext === ".csv") return "text/csv";
  if (ext === ".json") return "application/json";
  if (ext === ".xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (TEXT_EXT_RE.test(filePath)) return "text/plain";
  return "application/octet-stream";
}

function buildFileMetaPayload(filePath, maxTextBytes = 120 * 1024) {
  const st = fs.statSync(filePath);
  const name = path.basename(filePath);
  const mime = guessMime(filePath);
  const ext = path.extname(filePath).toLowerCase();
  let textPreview = "";
  let dataUrl = "";

  if (TEXT_EXT_RE.test(name) && st.size <= maxTextBytes * 2) {
    const buf = fs.readFileSync(filePath);
    textPreview = buf.subarray(0, maxTextBytes).toString("utf-8");
  } else if (IMAGE_MIME_MAP[ext] && st.size <= 3 * 1024 * 1024) {
    const buf = fs.readFileSync(filePath);
    dataUrl = `data:${mime};base64,${buf.toString("base64")}`;
  }

  return { name, path: filePath, size: st.size, mime, textPreview, dataUrl };
}

ipcMain.handle("files:pick", async (event, { multiple = true, filters = [] } = {}) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const props = ["openFile"];
    if (multiple) props.push("multiSelections");
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: "Selecionar Arquivo(s) — STAGE//OS",
      properties: props,
      filters: Array.isArray(filters) && filters.length ? filters : [{ name: "Todos os arquivos", extensions: ["*"] }]
    });
    if (canceled || !filePaths?.length) return { ok: false, canceled: true, files: [] };
    const files = filePaths.map(fp => buildFileMetaPayload(fp, 120 * 1024));
    return { ok: true, files };
  } catch (err) {
    return { ok: false, files: [], error: err?.message || "Erro ao selecionar arquivos." };
  }
});

ipcMain.handle("files:readLocal", async (_event, filePath) => {
  try {
    const fp = String(filePath || "").trim();
    if (!fp || !fs.existsSync(fp)) return { ok: false, error: "Arquivo não encontrado no disco." };
    const st = fs.statSync(fp);
    if (st.isDirectory()) return { ok: false, error: "O caminho informado é uma pasta." };
    const meta = buildFileMetaPayload(fp, 250 * 1024);
    return { ok: true, ...meta };
  } catch (err) {
    return { ok: false, error: err?.message || "Erro ao ler arquivo local." };
  }
});

ipcMain.handle("files:saveAttachment", async (event, { name = "anexo.txt", dataBase64 = "", textContent = "" } = {}) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const safeName = path.basename(String(name || "anexo.txt"));
    const defaultPath = path.join(app.getPath("downloads"), safeName);
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: "Salvar Anexo — STAGE//OS",
      defaultPath
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    if (dataBase64) {
      const cleanB64 = String(dataBase64).replace(/^data:[^;]+;base64,/, "");
      fs.writeFileSync(filePath, Buffer.from(cleanB64, "base64"));
    } else {
      fs.writeFileSync(filePath, String(textContent || ""), "utf-8");
    }
    return { ok: true, filePath };
  } catch (err) {
    return { ok: false, error: err?.message || "Erro ao salvar anexo." };
  }
});

ipcMain.handle("asset:download:cancel", () => {
  if (activeAssetDownload) {
    try { activeAssetDownload.abort(); } catch {}
    activeAssetDownload = null;
    return { ok: true };
  }
  return { ok: false };
});

ipcMain.handle("asset:download", async (event, { url, filename }) => {
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
    return { ok: false, message: "URL inválida." };
  }
  const win = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: "Salvar Ativo da Release",
    defaultPath: filename,
    filters: [{ name: "Todos os arquivos", extensions: ["*"] }]
  });
  if (canceled || !filePath) return { ok: false, canceled: true };

  win.webContents.send("asset:download:progress", { state: "starting", filePath, received: 0, total: 0 });

  return new Promise((resolve) => {
    let settled = false;
    let currentReq = null;
    let fileStream = null;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      activeAssetDownload = null;
      resolve(res);
    };

    activeAssetDownload = {
      abort: () => {
        if (currentReq) { try { currentReq.destroy(); } catch {} }
        if (fileStream) { try { fileStream.destroy(); } catch {} }
        fs.unlink(filePath, () => {});
        if (!win.isDestroyed()) {
          win.webContents.send("asset:download:progress", { state: "canceled", filePath });
        }
        finish({ ok: false, canceled: true });
      }
    };

    const fetchWithRedirects = (targetUrl, depth = 0) => {
      if (depth > 5) {
        if (!win.isDestroyed()) win.webContents.send("asset:download:progress", { state: "error", filePath, error: "Muitos redirecionamentos" });
        return finish({ ok: false, message: "Muitos redirecionamentos" });
      }
      const protocol = targetUrl.startsWith("https:") ? https : http;
      currentReq = protocol.get(targetUrl, { headers: { "User-Agent": "STAGE-OS-Updater" } }, (response) => {
        if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
          if (!win.isDestroyed()) win.webContents.send("asset:download:progress", { state: "redirecting", filePath });
          response.resume();
          fetchWithRedirects(response.headers.location, depth + 1);
          return;
        }
        if (response.statusCode !== 200) {
          response.resume();
          if (!win.isDestroyed()) win.webContents.send("asset:download:progress", { state: "error", filePath, error: `HTTP ${response.statusCode}` });
          return finish({ ok: false, message: `HTTP ${response.statusCode}` });
        }

        const total = parseInt(response.headers["content-length"] || "0", 10);
        let received = 0;
        fileStream = fs.createWriteStream(filePath);

        response.on("data", (chunk) => {
          if (settled) return;
          received += chunk.length;
          fileStream.write(chunk);
          const percent = total > 0 ? Math.round((received / total) * 100) : -1;
          if (!win.isDestroyed()) {
            win.webContents.send("asset:download:progress", { state: "downloading", filePath, received, total, percent });
          }
        });

        response.on("end", () => {
          if (settled) return;
          fileStream.end(() => {
            if (!win.isDestroyed()) {
              win.webContents.send("asset:download:progress", { state: "completed", filePath, received, total });
            }
            finish({ ok: true, filePath });
          });
        });

        response.on("error", (err) => {
          if (fileStream) fileStream.destroy();
          fs.unlink(filePath, () => {});
          if (!win.isDestroyed()) win.webContents.send("asset:download:progress", { state: "error", filePath, error: err.message });
          finish({ ok: false, message: err.message });
        });

        fileStream.on("error", (err) => {
          response.destroy();
          fs.unlink(filePath, () => {});
          if (!win.isDestroyed()) win.webContents.send("asset:download:progress", { state: "error", filePath, error: err.message });
          finish({ ok: false, message: err.message });
        });
      });

      currentReq.on("error", (err) => {
        if (settled) return;
        if (!win.isDestroyed()) win.webContents.send("asset:download:progress", { state: "error", filePath, error: err.message });
        finish({ ok: false, message: err.message });
      });
    };

    fetchWithRedirects(url, 0);
  });
});
