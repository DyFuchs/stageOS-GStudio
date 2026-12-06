/**
 * STAGE//OS — Camada de acesso web (v1.6)
 * Contas locais (scrypt), sessão por cookie HttpOnly assinado, página de login,
 * servidor estático autenticado e parser XLSX (zip + XML), sem dependências.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");

const COOKIE_NAME = "stageos_session";
const SESSION_DAYS = 30;
const LOGIN_WINDOW_MS = 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 5;

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
  return dir;
}

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return fallback;
  }
}

function writeJson(file, data) {
  try {
    ensureDir(path.dirname(file));
    fs.writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
    return true;
  } catch (_) {
    return false;
  }
}

function createAccessStore(baseDir) {
  const dir = ensureDir(path.join(baseDir, "external-access"));
  const usersFile = path.join(dir, "users.json");
  const secretFile = path.join(dir, "session-secret");
  const attachmentsDir = ensureDir(path.join(baseDir, "attachments"));
  const driveFile = path.join(baseDir, "drive-config.json");
  const tokenFile = path.join(baseDir, "drive-token.json");
  const attempts = new Map();

  let secret = "";
  try {
    if (fs.existsSync(secretFile)) secret = fs.readFileSync(secretFile, "utf8").trim();
    if (!secret) {
      secret = crypto.randomBytes(32).toString("hex");
      fs.writeFileSync(secretFile, secret, "utf8");
    }
  } catch (_) {
    secret = crypto.randomBytes(32).toString("hex");
  }

  const readUsers = () => {
    const data = readJson(usersFile, []);
    return Array.isArray(data) ? data : [];
  };
  const writeUsers = (users) => writeJson(usersFile, users);

  const hashPassword = (password, salt = crypto.randomBytes(16).toString("hex")) => {
    const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
    return { salt, hash };
  };

  const listUsers = () => readUsers().map(u => ({
    id: u.id,
    username: u.username,
    createdAt: u.createdAt,
    lastLoginAt: u.lastLoginAt || null
  }));

  const createUser = (username, password) => {
    const user = String(username || "").trim();
    const pass = String(password || "");
    if (user.length < 2) return { ok: false, reason: "Usuário precisa de ao menos 2 caracteres." };
    if (pass.length < 6) return { ok: false, reason: "Senha precisa de ao menos 6 caracteres." };
    const users = readUsers();
    if (users.some(u => u.username.toLowerCase() === user.toLowerCase())) {
      return { ok: false, reason: "Este usuário já existe." };
    }
    const { salt, hash } = hashPassword(pass);
    const record = { id: crypto.randomBytes(8).toString("hex"), username: user, salt, hash, createdAt: Date.now() };
    users.push(record);
    writeUsers(users);
    return { ok: true, user: { id: record.id, username: record.username, createdAt: record.createdAt } };
  };

  const deleteUser = (id) => {
    const users = readUsers();
    const next = users.filter(u => u.id !== id);
    if (next.length === users.length) return { ok: false, reason: "Usuário não encontrado." };
    writeUsers(next);
    return { ok: true };
  };

  const verifyUser = (username, password, ip = "local") => {
    const now = Date.now();
    const list = (attempts.get(ip) || []).filter(t => now - t < LOGIN_WINDOW_MS);
    if (list.length >= LOGIN_MAX_ATTEMPTS) {
      return { ok: false, rateLimited: true, reason: "Muitas tentativas. Aguarde 1 minuto." };
    }
    const users = readUsers();
    const user = users.find(u => u.username.toLowerCase() === String(username || "").trim().toLowerCase());
    let valid = false;
    if (user) {
      try {
        const { hash } = hashPassword(String(password || ""), user.salt);
        valid = crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(user.hash, "hex"));
      } catch (_) {
        valid = false;
      }
    }
    if (!valid) {
      list.push(now);
      attempts.set(ip, list);
      return { ok: false, reason: "Usuário ou senha inválidos." };
    }
    attempts.delete(ip);
    user.lastLoginAt = now;
    writeUsers(users);
    return { ok: true, user: { id: user.id, username: user.username } };
  };

  const sign = (value) => crypto.createHmac("sha256", secret).update(value).digest("base64url");

  const createSession = (username, room) => {
    const payload = Buffer.from(JSON.stringify({
      u: username,
      r: room,
      exp: Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000
    })).toString("base64url");
    return `${payload}.${sign(payload)}`;
  };

  const verifySession = (token) => {
    if (!token || typeof token !== "string" || !token.includes(".")) return null;
    const [payload, sig] = token.split(".");
    if (!payload || !sig) return null;
    const expected = sign(payload);
    try {
      if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    } catch (_) {
      return null;
    }
    try {
      const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      if (!data?.u || !data?.exp || data.exp < Date.now()) return null;
      return data;
    } catch (_) {
      return null;
    }
  };

  const parseCookies = (header) => {
    const out = {};
    String(header || "").split(";").forEach(part => {
      const idx = part.indexOf("=");
      if (idx < 0) return;
      const key = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      if (key) out[key] = decodeURIComponent(val);
    });
    return out;
  };

  const sessionCookie = (token, secure) => {
    const maxAge = SESSION_DAYS * 24 * 60 * 60;
    return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
  };

  const clearCookie = () => `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

  const saveAttachment = (name, buffer, mime = "application/octet-stream") => {
    const id = crypto.randomBytes(10).toString("hex");
    const safeName = path.basename(String(name || "arquivo"));
    const filePath = path.join(attachmentsDir, id);
    fs.writeFileSync(filePath, buffer);
    writeJson(`${filePath}.json`, { id, name: safeName, mime, size: buffer.length, createdAt: Date.now() });
    return { ok: true, id, filePath, name: safeName, size: buffer.length, mime };
  };

  const getAttachment = (id) => {
    if (!/^[a-f0-9]{6,40}$/i.test(String(id || ""))) return null;
    const filePath = path.join(attachmentsDir, String(id));
    if (!fs.existsSync(filePath)) return null;
    const meta = readJson(`${filePath}.json`, { id, name: id, mime: "application/octet-stream" });
    return { filePath, meta };
  };

  const getDriveConfig = () => {
    const cfg = readJson(driveFile, null);
    if (cfg?.clientId) return cfg;
    if (process.env.GOOGLE_CLIENT_ID) {
      return { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET || "" };
    }
    return null;
  };
  const setDriveConfig = (cfg) => writeJson(driveFile, cfg || {});
  const getDriveToken = () => readJson(tokenFile, null);
  const setDriveToken = (tok) => writeJson(tokenFile, tok || {});

  return {
    dir,
    attachmentsDir,
    listUsers,
    createUser,
    deleteUser,
    verifyUser,
    countUsers: () => readUsers().length,
    createSession,
    verifySession,
    parseCookies,
    sessionCookie,
    clearCookie,
    saveAttachment,
    getAttachment,
    getDriveConfig,
    setDriveConfig,
    getDriveToken,
    setDriveToken,
    COOKIE_NAME
  };
}

const STATIC_MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".map": "application/json; charset=utf-8",
  ".wasm": "application/wasm"
};

function serveFile(res, filePath, { cache = "no-cache", inject = "" } = {}) {
  try {
    const ext = path.extname(filePath).toLowerCase();
    let body = null;
    if (inject && ext === ".html") {
      body = fs.readFileSync(filePath, "utf8");
      body = body.replace("</head>", `<script>${inject}</script>\n</head>`);
    }
    const headers = {
      "Content-Type": STATIC_MIME[ext] || "application/octet-stream",
      "Cache-Control": cache,
      "X-Content-Type-Options": "nosniff"
    };
    if (body !== null) {
      res.writeHead(200, headers);
      res.end(body);
      return;
    }
    const st = fs.statSync(filePath);
    res.writeHead(200, { ...headers, "Content-Length": st.size });
    fs.createReadStream(filePath).pipe(res);
  } catch (_) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

function loginPageHtml({ error = "", hasUsers = true } = {}) {
  return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>STAGE//OS — Entrar</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100dvh; display:grid; place-items:center; padding:20px;
    background: radial-gradient(circle at 25% 20%, rgba(0,240,181,.14), transparent 55%),
                radial-gradient(circle at 75% 80%, rgba(168,85,247,.16), transparent 55%), #08090e;
    color:#eef2f8; font-family: system-ui, -apple-system, sans-serif; }
  .box { width:100%; max-width:380px; padding:22px; border-radius:18px;
    background: rgba(12,15,24,.94); border:1px solid rgba(0,240,181,.28);
    box-shadow: 0 26px 70px rgba(0,0,0,.55); }
  .logo { width:46px; height:46px; border-radius:13px; display:grid; place-items:center; font-weight:900;
    background: linear-gradient(135deg,#00f0b5,#a855f7); color:#05080d; margin-bottom:12px; }
  h1 { font-size:18px; margin:0 0 4px; letter-spacing:.02em; }
  p { margin:0 0 16px; font-size:12.5px; color:#94a3b8; line-height:1.5; }
  label { display:block; font-size:11.5px; color:#94a3b8; margin:0 0 4px; text-transform:uppercase; letter-spacing:.08em; }
  input { width:100%; padding:11px 12px; font-size:16px; border-radius:10px; border:1px solid rgba(255,255,255,.12);
    background: rgba(255,255,255,.04); color:#eef2f8; margin-bottom:12px; }
  input:focus { outline:2px solid rgba(0,240,181,.45); border-color:rgba(0,240,181,.6); }
  button { width:100%; padding:12px; font-size:14px; font-weight:700; border:0; border-radius:10px; cursor:pointer;
    background: linear-gradient(135deg,#00f0b5,#38bdf8); color:#04121a; }
  button:disabled { opacity:.6; }
  .err { background: rgba(251,113,133,.12); border:1px solid rgba(251,113,133,.4); color:#fecdd3;
    padding:8px 10px; border-radius:8px; font-size:12px; margin-bottom:12px; }
  .hint { font-size:11px; color:#64748b; margin-top:14px; line-height:1.5; }
</style></head>
<body>
  <form class="box" id="f">
    <div class="logo">S//</div>
    <h1>STAGE//OS</h1>
    <p>Acesso externo protegido. Entre com a conta criada pelo Host em <strong>Configurações → Acesso Externo</strong>.</p>
    ${error ? `<div class="err">${error}</div>` : ""}
    ${hasUsers ? "" : `<div class="err">Nenhuma conta de acesso criada ainda. Crie uma no app Desktop.</div>`}
    <label>Usuário</label>
    <input id="u" autocomplete="username" autocapitalize="none" required>
    <label>Senha</label>
    <input id="p" type="password" autocomplete="current-password" required>
    <button id="go" type="submit">Entrar</button>
    <div class="hint">Se você recebeu um link de convite, abra o link completo — ele autentica este navegador automaticamente.</div>
  </form>
  <script>
    const f = document.getElementById('f');
    const err = (msg) => {
      let el = document.querySelector('.err');
      if (!el) { el = document.createElement('div'); el.className = 'err'; f.prepend(el); }
      el.textContent = msg;
    };
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('go');
      btn.disabled = true; btn.textContent = 'Entrando...';
      try {
        const res = await fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: document.getElementById('u').value, password: document.getElementById('p').value })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { err(data.reason || 'Não foi possível entrar.'); btn.disabled = false; btn.textContent = 'Entrar'; return; }
        location.replace('/');
      } catch (_) {
        err('Falha de rede.'); btn.disabled = false; btn.textContent = 'Entrar';
      }
    });
  </script>
</body></html>`;
}

// ==================== XLSX (zip + sharedStrings + sheet1) ====================
function findEocd(buf) {
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

function unzipEntries(buf) {
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error("Arquivo não é um XLSX/ZIP válido.");
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buf.readUInt16LE(offset + 10);
    const compSize = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const data = buf.subarray(dataStart, dataStart + compSize);
    if (method === 0) entries.set(name, data);
    else if (method === 8) {
      try { entries.set(name, zlib.inflateRawSync(data)); } catch (_) {}
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function decodeXml(s) {
  return String(s || "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&");
}

function stripTagsKeepText(xml) {
  const texts = [];
  const re = /<t[^>]*>([\s\S]*?)<\/t>/g;
  let m;
  while ((m = re.exec(xml))) texts.push(decodeXml(m[1]));
  return texts.join("");
}

function columnIndex(ref) {
  const letters = String(ref || "").replace(/[^A-Z]/gi, "").toUpperCase();
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return Math.max(0, n - 1);
}

function parseXlsxBuffer(buffer, { maxRows = 5000 } = {}) {
  const entries = unzipEntries(buffer);
  const sharedRaw = entries.get("xl/sharedStrings.xml");
  const shared = [];
  if (sharedRaw) {
    const xml = sharedRaw.toString("utf8");
    const re = /<si[\s\S]*?<\/si>/g;
    let m;
    while ((m = re.exec(xml))) shared.push(stripTagsKeepText(m[0]));
  }
  const sheetName = [...entries.keys()].find(n => /^xl\/worksheets\/sheet1\.xml$/i.test(n)) ||
    [...entries.keys()].find(n => /^xl\/worksheets\/.*\.xml$/i.test(n));
  if (!sheetName) throw new Error("Planilha não encontrada no XLSX.");
  const sheetXml = entries.get(sheetName).toString("utf8");
  const rows = [];
  const rowRe = /<row[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(sheetXml)) && rows.length < maxRows) {
    const cells = [];
    const cellRe = /<c([^>]*)>([\s\S]*?)<\/c>/g;
    let cm;
    while ((cm = cellRe.exec(rm[1]))) {
      const attrs = cm[1] || "";
      const inner = cm[2] || "";
      const refMatch = attrs.match(/r="([A-Z]+\d+)"/i);
      const tMatch = attrs.match(/t="([^"]+)"/i);
      const idx = refMatch ? columnIndex(refMatch[1]) : cells.length;
      let value = "";
      if (tMatch?.[1] === "s") {
        const vm = inner.match(/<v>([\s\S]*?)<\/v>/);
        value = vm ? (shared[Number(vm[1])] || "") : "";
      } else if (tMatch?.[1] === "inlineStr") {
        value = stripTagsKeepText(inner);
      } else {
        const vm = inner.match(/<v>([\s\S]*?)<\/v>/);
        value = vm ? decodeXml(vm[1]) : "";
      }
      cells[idx] = value;
    }
    rows.push(Array.from({ length: cells.length }, (_, i) => cells[i] ?? ""));
  }
  return { ok: true, rows, sheet: sheetName, sharedCount: shared.length };
}

module.exports = {
  createAccessStore,
  serveFile,
  loginPageHtml,
  parseXlsxBuffer,
  STATIC_MIME
};
