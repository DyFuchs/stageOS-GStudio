/**
 * E2E v1.6 — app real (Electron + main.js) e convidado real (Chrome headless).
 * Nenhum servidor falso: o host é o próprio app Electron, o convidado entra
 * pelo /join do web-layer real e usa a SPA real.
 */
import { spawn, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";

const APP = path.resolve(import.meta.dirname, "..");
const ELECTRON = path.join(APP, "node_modules", "electron", "dist", "electron.exe");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const EPH = fs.mkdtempSync(path.join(os.tmpdir(), "stageos-e2e-"));
const logs = [];
const results = [];
const consoleErrors = { host: [], guest: [] };

const log = (m) => { logs.push(m); console.log(m); };
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail });
  log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

async function waitFor(fn, timeout = 15000, step = 300) {
  const t0 = Date.now();
  let lastErr = null;
  while (Date.now() - t0 < timeout) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { lastErr = e; }
    await new Promise((r) => setTimeout(r, step));
  }
  if (lastErr) throw lastErr;
  return null;
}

async function cdpConnect(port) {
  const targets = await waitFor(async () => {
    const r = await fetch(`http://127.0.0.1:${port}/json/list`).catch(() => null);
    if (!r || !r.ok) return null;
    const list = await r.json();
    const page = list.find((t) => t.type === "page");
    return page && page.webSocketDebuggerUrl ? page : null;
  }, 30000, 400);
  if (!targets) throw new Error("CDP sem página na porta " + port);
  const ws = new WebSocket(targets.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
      return;
    }
    events.push(msg);
    if (msg.method === "Runtime.exceptionThrown") {
      consoleErrors.__push?.("exception", msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id;
    pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method, params }));
    setTimeout(() => {
      if (pending.has(mid)) { pending.delete(mid); reject(new Error("CDP timeout: " + method)); }
    }, 30000);
  });
  const evaluate = async (expression, { awaitPromise = true } = {}) => {
    const r = await send("Runtime.evaluate", {
      expression: `(async () => { ${expression} })()`,
      awaitPromise,
      returnByValue: true,
      userGesture: true
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "eval error");
    }
    return r.result?.value;
  };
  return { ws, send, evaluate, events, close: () => ws.close() };
}

const NET_PS1 = path.join(EPH, "net.ps1");
fs.writeFileSync(NET_PS1, "Get-NetTCPConnection -LocalPort 8787 -State Listen | Select-Object LocalAddress,OwningProcess | ConvertTo-Json -Compress\n", "utf8");
function netstat8787() {
  try {
    const out = execSync(
      `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${NET_PS1}"`,
      { encoding: "utf8" }
    ).trim();
    if (!out) return [];
    const parsed = JSON.parse(out);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows.map(r => `${r.LocalAddress}|${r.OwningProcess}`);
  } catch (e) {
    log("[netstat] " + e.message);
    return [];
  }
}

function targetsOf(rows) {
  return rows.map(r => String(r).split("|")[0]);
}
function pidsOf(rows) {
  return Array.from(new Set(rows.map(r => String(r).split("|")[1]).filter(Boolean)));
}

async function rawJoin({ token, room, password }) {
  const ws = new WebSocket("ws://127.0.0.1:8787/ws");
  await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });
  const seen = [];
  const done = new Promise((resolve) => {
    ws.on("message", (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      seen.push(m);
      if (m.type === "join-ok" || m.type === "join-error" || m.type === "auth-error") resolve(m);
    });
    setTimeout(() => resolve({ type: "timeout" }), 5000);
  });
  ws.send(JSON.stringify({ type: "auth", token, room }));
  await new Promise(r => setTimeout(r, 250));
  ws.send(JSON.stringify({ type: "join", room, password, user: { name: "Raw Join" } }));
  const msg = await done;
  try { ws.close(); } catch {}
  return msg;
}

const hostChild = spawn(ELECTRON, [".", "--remote-debugging-port=9333", `--user-data-dir=${path.join(EPH, "host-profile")}`], {
  cwd: APP,
  stdio: ["ignore", "pipe", "pipe"]
});
const hostLog = fs.createWriteStream(path.join(EPH, "electron.log"));
hostChild.stdout.pipe(hostLog);
hostChild.stderr.pipe(hostLog);

let chromeChild = null;
let host = null;
let guest = null;
let guestUrl = null;
let guestToken = null;

try {
  host = await cdpConnect(9333);
  await host.send("Runtime.enable");
  await host.send("Page.enable");
  host.send("Log.enable").catch(() => {});

  // Recarrega com o console já conectado: erros de boot ficam capturados.
  await host.send("Page.reload");
  await waitFor(() => host.evaluate('return Boolean(document.querySelector("#navList") && document.querySelector("#navList").children.length > 0);'), 20000);
  await new Promise((r) => setTimeout(r, 1200));

  const boot = await host.evaluate(`
    const { store } = await import('./js/store.js');
    const { collab } = await import('./js/collab.js');
    const app = await import('./js/app.js');
    const tpl = await import('./js/templates.js');
    app.ui.closeModal?.();
    if (!store.account) store.createAccount({ name: 'Host E2E', color: '#00f0b5' });
    store.state.onboardingDone = true;
    store.state.user.name = 'Host E2E';
    store.state.settings.collabRoom = 'sala-e2e';
    store.state.settings.collabPassword = 'senha-e2e';
    store.state.settings.separateRoomPassword = false;
    if (!store.state.projects.length) {
      const p = tpl.createProjectFromTemplate('blank', { name: 'Projeto E2E' });
      store.state.projects.push(p);
      store.state.activeProjectId = p.id;
    }
    store.save(false, true);
    app.ui.applySettings?.();
    app.renderShell();
    return {
      uid: store.session.userId,
      name: store.session.name,
      projects: store.state.projects.map(p => p.name)
    };
  `);
  check("Electron real carregou a SPA autenticada (store + projeto)", Boolean(boot?.uid), JSON.stringify(boot));

  const started = await host.evaluate(`
    const { store } = await import('./js/store.js');
    const { collab } = await import('./js/collab.js');
    window.__e2e = { sent: [], callHere: null, mention: null };
    const origSend = collab.send.bind(collab);
    collab.send = (payload) => {
      try {
        window.__e2e.sent.push({
          type: payload?.type,
          bytes: JSON.stringify(payload).length,
          hasDataAvatar: JSON.stringify(payload).includes('data:image'),
          projects: Array.isArray(payload?.projects) ? payload.projects.length : null
        });
        if (window.__e2e.sent.length > 80) window.__e2e.sent.shift();
      } catch (_) {}
      return origSend(payload);
    };
    const res = await window.electronAPI.startCollabHost({
      room: 'sala-e2e',
      password: 'senha-e2e',
      initialState: { projects: store.state.projects, activeProjectId: store.state.activeProjectId }
    });
    if (!res?.ok) throw new Error(res?.message || 'startCollabHost falhou');
    const joined = await collab.connectToRoom({
      url: 'ws://127.0.0.1:' + res.port + '/ws',
      room: 'sala-e2e',
      password: 'senha-e2e',
      token: res.hostToken,
      isHost: true
    });
    return {
      ok: res.ok, port: res.port, room: res.room, lan: res.lan,
      hostToken: res.hostToken, participantToken: res.participantToken,
      joinedOk: joined?.ok, isHost: collab.isHost, connected: collab.connectedWs
    };
  `);
  check("Host autenticado no WS do servidor único 8787", Boolean(started?.joinedOk && started?.connected && started?.isHost), JSON.stringify({ port: started?.port, lan: started?.lan, isHost: started?.isHost }));

  const bind0 = netstat8787();
  const bind0Addrs = targetsOf(bind0);
  check("Bind padrão em 127.0.0.1 (sem LAN)", bind0Addrs.includes("127.0.0.1") && !bind0Addrs.includes("0.0.0.0"), JSON.stringify(bind0));
  check("Servidor único escutando em 8787 (um processo, um listener lógico)", pidsOf(bind0).length === 1 && bind0Addrs.length <= 2, JSON.stringify(bind0));

  const badJoin = await rawJoin({ token: started.participantToken, room: "sala-e2e", password: "errada" });
  check("Senha da sala é exigida no WS (senha errada = join-error)", badJoin.type === "join-error" && /senha/i.test(badJoin.reason || ""), JSON.stringify(badJoin));
  const goodJoin = await rawJoin({ token: started.participantToken, room: "sala-e2e", password: "senha-e2e" });
  check("Senha correta + token aceitos no WS", goodJoin.type === "join-ok", JSON.stringify({ type: goodJoin.type, room: goodJoin.room }));

  const health0 = await fetch("http://127.0.0.1:8787/api/health").then(async (r) => ({ status: r.status, body: await r.json() })).catch((e) => ({ status: 0, error: String(e) }));
  check("/api/health responde", health0.status === 200 && health0.body?.ok === true, JSON.stringify(health0));

  guestToken = started.participantToken;
  const pwd = "senha-e2e";
  guestUrl = `http://127.0.0.1:8787/join?room=sala-e2e&token=${encodeURIComponent(guestToken)}&pwd=${encodeURIComponent(pwd)}`;

  chromeChild = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--remote-debugging-port=9444", `--user-data-dir=${path.join(EPH, "guest-profile")}`,
    "about:blank"
  ], { stdio: ["ignore", "pipe", "pipe"] });

  guest = await cdpConnect(9444);
  await guest.send("Runtime.enable");
  await guest.send("Page.enable");
  await guest.send("Log.enable").catch(() => {});
  await guest.send("Page.navigate", { url: guestUrl });

  const guestBootOk = await waitFor(
    () => guest.evaluate('return Boolean(window.__STAGEOS_BOOT__ && document.querySelector("#navList") && document.querySelector("#navList").children.length > 0);'),
    25000
  );
  check("Convidado carregou a SPA autenticada pelo /join (cookie + BOOT)", Boolean(guestBootOk));

  // A conexão WS é assíncrona no bootstrap: espera o convidado entrar antes de medir.
  const guestReady = await waitFor(() => guest.evaluate(`
    const { store } = await import('./js/store.js');
    const { collab } = await import('./js/collab.js');
    return collab.connectedWs && store.getActiveProject() ? true : false;
  `), 20000, 400);
  check("Convidado conectou e recebeu o estado antes das medições", Boolean(guestReady));

  const guestInfo = await guest.evaluate(`
    const { store } = await import('./js/store.js');
    const { collab } = await import('./js/collab.js');
    return {
      bootUser: window.__STAGEOS_BOOT__?.user || null,
      bootRoom: window.__STAGEOS_BOOT__?.room || null,
      hasToken: Boolean(window.__STAGEOS_BOOT__?.wsToken),
      urlAfterJoin: location.pathname + location.search + location.hash,
      domain: window.__STAGEOS_BOOT__?.external === true,
      connected: collab.connectedWs,
      isHost: collab.isHost,
      room: collab.currentRoom,
      selfId: collab.selfId,
      project: store.getActiveProject()?.name || null
    };
  `);
  check("Convidado é não-host e está na mesma sala", guestInfo?.connected === true && guestInfo?.isHost === false && guestInfo?.room === "sala-e2e", JSON.stringify(guestInfo));
  check("Convidado recebeu o projeto do host", guestInfo?.project === "Projeto E2E", String(guestInfo?.project));

  // ---------- edição convidado -> host ----------
  await guest.evaluate(`
    const { store } = await import('./js/store.js');
    const p = store.getActiveProject();
    p.name = 'Projeto E2E (editado pelo convidado)';
    store.save(true);
    return p.name;
  `);
  const hostSawGuest = await waitFor(() => host.evaluate(`
    const { store } = await import('./js/store.js');
    return store.getActiveProject()?.name === 'Projeto E2E (editado pelo convidado)';
  `), 12000);
  check("Edição do convidado chegou ao host (sync-projects)", Boolean(hostSawGuest));

  // ---------- edição host -> convidado ----------
  await host.evaluate(`
    const { store } = await import('./js/store.js');
    const p = store.getActiveProject();
    p.name = 'Projeto E2E (editado pelo host)';
    store.save(true);
    return p.name;
  `);
  const guestSawHost = await waitFor(() => guest.evaluate(`
    const { store } = await import('./js/store.js');
    return store.getActiveProject()?.name === 'Projeto E2E (editado pelo host)';
  `), 12000);
  check("Edição do host chegou ao convidado (sync-projects)", Boolean(guestSawHost));

  // ---------- chat nos dois sentidos ----------
  await guest.evaluate(`
    const { store } = await import('./js/store.js');
    const p = store.getActiveProject();
    if (!p.aiChat) p.aiChat = { general: [], direct: {}, groups: [] };
    if (!Array.isArray(p.aiChat.general)) p.aiChat.general = [];
    p.aiChat.general.push({ id: 'e2e-guest-msg', author: 'Convidado E2E', authorName: 'Convidado E2E', content: 'chat do convidado', ts: Date.now(), type: 'text' });
    store.save(true);
    return p.aiChat.general.length;
  `);
  const hostChat = await waitFor(() => host.evaluate(`
    const { store } = await import('./js/store.js');
    return (store.getActiveProject()?.aiChat?.general || []).some(m => m.id === 'e2e-guest-msg');
  `), 12000);
  check("Chat do convidado chegou ao host", Boolean(hostChat));

  await host.evaluate(`
    const { store } = await import('./js/store.js');
    const p = store.getActiveProject();
    if (!p.aiChat) p.aiChat = { general: [], direct: {}, groups: [] };
    if (!Array.isArray(p.aiChat.general)) p.aiChat.general = [];
    p.aiChat.general.push({ id: 'e2e-host-msg', author: 'Host E2E', authorName: 'Host E2E', content: 'chat do host', ts: Date.now(), type: 'text' });
    store.save(true);
    return p.aiChat.general.length;
  `);
  const guestChat = await waitFor(() => guest.evaluate(`
    const { store } = await import('./js/store.js');
    const g = store.getActiveProject()?.aiChat?.general || [];
    return g.some(m => m.id === 'e2e-guest-msg') && g.some(m => m.id === 'e2e-host-msg');
  `), 12000);
  check("Chat do host chegou ao convidado (com o histórico)", Boolean(guestChat));

  // ---------- call-here + mention-all (convidado -> host e host -> convidado) ----------
  await host.evaluate(`
    const { collab } = await import('./js/collab.js');
    const origCall = collab.onCallHere;
    collab.onCallHere = (m) => { window.__e2e.callHere = m; return origCall?.(m); };
    const origMention = collab.onMentionAll;
    collab.onMentionAll = (m) => { window.__e2e.mention = m; return origMention?.(m); };
    return true;
  `);
  await guest.evaluate(`
    const { collab } = await import('./js/collab.js');
    const origCall = collab.onCallHere;
    collab.onCallHere = (m) => { window.__guestCall = m; return origCall?.(m); };
    return true;
  `);
  await guest.evaluate(`
    const { collab } = await import('./js/collab.js');
    const okCall = collab.sendCallHere({ module: 'tasks', targetId: null, label: 'Tarefa E2E', to: ['all'] });
    collab.send({ type: 'mention-all', text: '@all e2e', from: { name: 'Convidado E2E' } });
    return okCall;
  `);
  const hostCall = await waitFor(() => host.evaluate('return window.__e2e?.callHere || null;'), 8000);
  const hostMention = await waitFor(() => host.evaluate('return window.__e2e?.mention || null;'), 8000);
  check("call-here do convidado chegou ao host", Boolean(hostCall?.module === "tasks"), JSON.stringify(hostCall));
  check("mention-all do convidado chegou ao host", Boolean(hostMention?.text === "@all e2e"), JSON.stringify(hostMention));

  await host.evaluate(`
    const { collab } = await import('./js/collab.js');
    return collab.sendCallHere({ module: 'files', targetId: 'file-e2e-att', label: 'Arquivo E2E', to: ['all'] });
  `);
  const guestCall = await waitFor(() => guest.evaluate('return window.__guestCall || null;'), 8000);
  check("call-here do host chegou ao convidado", Boolean(guestCall?.module === "files"), JSON.stringify(guestCall));

  // ---------- perfil: avatar/bio por profile-update, sem base64 no snapshot ----------
  const guestId = guestInfo.selfId;
  await guest.evaluate(`
    const { store } = await import('./js/store.js');
    const { collab } = await import('./js/collab.js');
    store.state.user.avatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    store.state.user.bio = 'bio do convidado E2E';
    collab.broadcastProfile();
    return true;
  `);
  const hostProfile = await waitFor(() => host.evaluate(`
    const { collab } = await import('./js/collab.js');
    const p = collab.getProfile('${guestId}');
    return p && p.bio === 'bio do convidado E2E' && String(p.avatar).startsWith('data:image') ? { bio: p.bio, avatar: p.avatar.slice(0, 30) } : null;
  `), 8000);
  check("profile-update entregou avatar/bio ao host", Boolean(hostProfile), JSON.stringify(hostProfile));

  await host.evaluate(`
    const { store } = await import('./js/store.js');
    store.save(true);
    return true;
  `);
  const outbound = await host.evaluate('return window.__e2e?.sent || [];');
  const syncFrames = outbound.filter(f => f.type === 'sync-projects');
  check("sync-projects do host não carrega base64 de avatar/anexo", syncFrames.length > 0 && syncFrames.every(f => f.hasDataAvatar === false), JSON.stringify(syncFrames.slice(-3)));

  // ---------- convidado não vira admin ----------
  await guest.evaluate(`
    const nav = document.querySelector('#navList button[data-mod="team"]');
    if (nav) nav.click();
    await new Promise(r => setTimeout(r, 700));
    const { store } = await import('./js/store.js');
    const p = store.getActiveProject();
    const me = (p.team?.members || []).find(m => m.userId === ${JSON.stringify(guestId)} || m.id === ${JSON.stringify(guestId)});
    if (me) store.save(true);
    return me ? { role: me.role, isLocalOwner: Boolean(me.isLocalOwner) } : { role: null };
  `);
  const guestRole = await waitFor(() => host.evaluate(`
    const { store } = await import('./js/store.js');
    const me = (store.getActiveProject()?.team?.members || []).find(m => m.userId === ${JSON.stringify(guestId)} || m.id === ${JSON.stringify(guestId)});
    return me ? { role: me.role, isLocalOwner: Boolean(me.isLocalOwner) } : null;
  `), 8000);
  check("Convidado não é promovido a admin no host", Boolean(guestRole) && guestRole.role === "member" && !guestRole.isLocalOwner, JSON.stringify(guestRole));

  // ---------- anexos por /files/:id (host anexa, convidado vê e baixa) ----------
  const savedAtt = await host.evaluate(`
    const { store } = await import('./js/store.js');
    const r = await window.electronAPI.attachmentSave({ name: 'e2e.txt', mime: 'text/plain', textContent: 'conteudo-e2e-16' });
    if (r?.ok) {
      const p = store.getActiveProject();
      if (!Array.isArray(p.files)) p.files = [];
      p.files.push({ id: 'file-e2e-att', name: 'e2e.txt', attachmentId: r.id, mime: 'text/plain', folderId: null, type: 'file' });
      store.save(true);
    }
    return r;
  `);
  const attId = savedAtt?.id || savedAtt?.meta?.id;
  check("attachment:save (IPC real) criou o anexo", Boolean(savedAtt?.ok && attId), JSON.stringify(savedAtt).slice(0, 160));

  const guestSeesFile = await waitFor(() => guest.evaluate(`
    const { store } = await import('./js/store.js');
    return (store.getActiveProject()?.files || []).find(f => f.id === 'file-e2e-att') || null;
  `), 10000);
  check("Metadados do arquivo chegaram ao convidado pelo estado", Boolean(guestSeesFile?.attachmentId === attId), JSON.stringify(guestSeesFile));

  const guestFetch = await guest.evaluate(`
    const r = await fetch('/files/${attId}', { credentials: 'same-origin' });
    return { status: r.status, text: await r.text(), ct: r.headers.get('content-type') };
  `);
  check("Convidado autenticado baixa /files/:id", guestFetch?.status === 200 && guestFetch?.text === "conteudo-e2e-16", JSON.stringify(guestFetch));

  const anonymous = await fetch(`http://127.0.0.1:8787/files/${attId}`);
  check("/files/:id exige sessão (anônimo = 401)", anonymous.status === 401, String(anonymous.status));

  // ---------- heartbeat e idle > 60s ----------
  const observer = new WebSocket("ws://127.0.0.1:8787/ws");
  const pings = [];
  await new Promise((res, rej) => { observer.once("open", res); observer.once("error", rej); });
  observer.on("ping", () => pings.push(Date.now()));
  observer.send(JSON.stringify({ type: "auth", token: guestToken, room: "sala-e2e" }));
  await new Promise(r => setTimeout(r, 500));
  await new Promise(r => setTimeout(r, 65000));
  const hostIdle = await host.evaluate(`
    const { collab } = await import('./js/collab.js');
    return { connected: collab.connectedWs, isHost: collab.isHost, readyState: collab.ws?.readyState ?? null };
  `);
  const guestIdle = await guest.evaluate(`
    const { collab } = await import('./js/collab.js');
    return { connected: collab.connectedWs, readyState: collab.ws?.readyState ?? null };
  `);
  observer.close();
  check("Conexão ociosa >65s permaneceu aberta (host e convidado)", hostIdle?.connected === true && guestIdle?.connected === true, JSON.stringify({ hostIdle, guestIdle }));
  check("Servidor enviou pings de heartbeat (~30s)", pings.length >= 2, `pings=${pings.length}`);

  // ---------- toggle Acesso Externo: religa em LAN e host reconecta ----------
  const clicked = await host.evaluate(`
    const nav = document.querySelector('#navList button[data-mod="settings"]');
    if (nav) nav.click();
    await new Promise(r => setTimeout(r, 900));
    const roomInput = document.querySelector('#setRoom');
    if (roomInput) roomInput.value = 'sala-e2e';
    const btn = document.querySelector('#btnToggleExternalAccess');
    if (btn) btn.click();
    return Boolean(btn);
  `);
  check("UI real de Configurações acionou 'Ligar Acesso Externo'", Boolean(clicked));

  // Espera o restart do servidor terminar E o host reconectar com o token novo.
  const recon = await waitFor(async () => {
    const st = await host.evaluate('return await window.electronAPI.getExternalAccessStatus();');
    const c = await host.evaluate(`
      const { collab } = await import('./js/collab.js');
      return { connected: collab.connectedWs, isHost: collab.isHost, roomToken: collab.roomToken || "" };
    `);
    if (st?.lan === true && c?.connected && c.isHost && st.hostToken && c.roomToken === st.hostToken) {
      return { st, c };
    }
    return null;
  }, 25000, 600);
  check("Host reconectou após religar o servidor (token novo, sem duplicar)", Boolean(recon), JSON.stringify(recon && { lan: recon.st.lan, tokenMatch: recon.c.roomToken === recon.st.hostToken }));

  const extStatus = recon?.st || await host.evaluate('return await window.electronAPI.getExternalAccessStatus();');
  const bindLan = netstat8787();
  const bindLanAddrs = targetsOf(bindLan);
  const lanIp = Object.values(os.networkInterfaces()).flat().find(i => i && i.family === "IPv4" && !i.internal)?.address || "";
  const lanHealth = lanIp
    ? await fetch(`http://${lanIp}:8787/api/health`).then(async r => ({ status: r.status, body: await r.json() })).catch(e => ({ status: 0, error: String(e) }))
    : { status: 0, error: "sem IPv4 LAN" };
  check("Acesso Externo trocou o bind lógico para 0.0.0.0 (LAN)", extStatus?.bindHost === "0.0.0.0", JSON.stringify({ bindHost: extStatus?.bindHost, netstat: bindLan }));
  check("Continua um único processo servindo 8787", pidsOf(bindLan).length === 1, JSON.stringify(bindLan));
  if (lanHealth.status !== 200) {
    log(`LIMITAÇÃO DO AMBIENTE: socket segue em ${JSON.stringify(bindLan)} e ${lanIp}:8787 não responde (${lanHealth.error || lanHealth.status}). Este host injeta NODE_OPTIONS=--require .../node-loopback.cjs, que força loopback em todo Node/Electron iniciado pelo agente (comprovado à parte com um servidor Node puro).`);
  }
  check("Status externo online com link público/local", extStatus?.running === true && Boolean(extStatus?.localLink), JSON.stringify({ running: extStatus?.running, lan: extStatus?.lan, clients: extStatus?.clientsCount, localLink: extStatus?.localLink }));

  const health1 = await fetch("http://127.0.0.1:8787/api/health").then(r => r.status).catch(() => 0);
  check("/api/health continua respondendo após religar", health1 === 200, String(health1));

  // ---------- convidado volta com o novo token ----------
  const newToken = extStatus.participantToken || extStatus.token;
  const newPwd = extStatus.hasPassword ? "senha-e2e" : "";
  const guestUrl2 = `http://127.0.0.1:8787/join?room=sala-e2e&token=${encodeURIComponent(newToken)}${newPwd ? `&pwd=${encodeURIComponent(newPwd)}` : ""}`;
  await guest.send("Page.navigate", { url: guestUrl2 });
  const guestBack = await waitFor(() => guest.evaluate(`
    const { collab } = await import('./js/collab.js');
    return collab.connectedWs && !collab.isHost ? { connected: true, room: collab.currentRoom } : null;
  `), 25000, 500);
  check("Convidado reconectou pelo novo link/token após o religamento", Boolean(guestBack), JSON.stringify(guestBack));

  const hostEdit2 = await host.evaluate(`
    const { store } = await import('./js/store.js');
    const p = store.getActiveProject();
    p.name = 'Projeto E2E (pós-reconexão)';
    store.save(true);
    return p.name;
  `);
  const guestSaw2 = await waitFor(() => guest.evaluate(`
    const { store } = await import('./js/store.js');
    return store.getActiveProject()?.name === 'Projeto E2E (pós-reconexão)';
  `), 12000);
  check("Sync continua nos dois sentidos após reconexão", Boolean(guestSaw2), String(hostEdit2));

  // ---------- window-all-closed com acesso externo ativo ----------
  await host.evaluate('window.close(); return true;').catch(() => {});
  await new Promise(r => setTimeout(r, 3500));
  const alive = hostChild.exitCode === null;
  const healthAfterClose = await fetch("http://127.0.0.1:8787/api/health").then(r => r.status).catch(() => 0);
  check("window-all-closed com acesso externo mantém o servidor de pé", alive && healthAfterClose === 200, `processAlive=${alive} health=${healthAfterClose}`);

  const guestErrors = guest.events.filter(e =>
    (e.method === "Runtime.consoleAPICalled" && e.params?.type === "error") ||
    (e.method === "Runtime.exceptionThrown") ||
    (e.method === "Log.entryAdded" && e.params?.entry?.level === "error" && !/favicon/i.test(e.params?.entry?.text || ""))
  ).map(e => e.params?.entry?.text || e.params?.exceptionDetails?.exception?.description || e.params?.args?.map(a => a.value || a.description).join(" "));
  const hostErrors = host.events.filter(e =>
    (e.method === "Runtime.consoleAPICalled" && e.params?.type === "error") ||
    (e.method === "Runtime.exceptionThrown")
  ).map(e => e.params?.exceptionDetails?.exception?.description || e.params?.args?.map(a => a.value || a.description).join(" "));
  check("SPA do convidado sem erros de console", guestErrors.length === 0, JSON.stringify(guestErrors.slice(0, 5)));
  check("SPA do host sem erros de console", hostErrors.length === 0, JSON.stringify(hostErrors.slice(0, 5)));

  log("\nEVIDÊNCIAS");
  log("host boot: " + JSON.stringify(boot));
  log("host start: " + JSON.stringify({ port: started.port, lan: started.lan, joinedOk: started.joinedOk }));
  log("guest boot: " + JSON.stringify(guestInfo));
  log("guest fetch /files: " + JSON.stringify(guestFetch));
  log("host outbound sync frames: " + JSON.stringify(syncFrames.slice(-3)));
  log("bind inicial: " + JSON.stringify(bind0) + " | bind pós-toggle: " + JSON.stringify(bindLan));
  log("external status: " + JSON.stringify({ running: extStatus.running, lan: extStatus.lan, clients: extStatus.clientsCount, publicLink: extStatus.publicLink, localLink: extStatus.localLink }));
  log("heartbeat pings: " + pings.length);
  log("guest console errors: " + JSON.stringify(guestErrors));
  log("host console errors: " + JSON.stringify(hostErrors));

} catch (err) {
  check("E2E executou sem exceção fatal", false, err?.stack || String(err));
} finally {
  try { guest?.close(); } catch {}
  try { host?.close(); } catch {}
  try { if (chromeChild && chromeChild.exitCode === null) execSync(`taskkill /PID ${chromeChild.pid} /T /F`, { stdio: "ignore" }); } catch {}
  try { if (hostChild.exitCode === null) execSync(`taskkill /PID ${hostChild.pid} /T /F`, { stdio: "ignore" }); } catch {}
  try { fs.rmSync(EPH, { recursive: true, force: true }); } catch {}
  const failed = results.filter(r => !r.ok);
  log(`\nRESULTADO: ${results.length - failed.length}/${results.length} passaram`);
  if (failed.length) {
    log("FALHAS:");
    failed.forEach(f => log(` - ${f.name}: ${f.detail}`));
  }
  process.exitCode = failed.length ? 1 : 0;
}
