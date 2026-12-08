/**
 * STAGE//OS — Server-side Shotgun Smartboard HTTPS Proxy & Spreadsheet Parser
 * Eliminates browser CORS failures when querying Shotgun APIs in web mode,
 * enforces a strict host allowlist (zero SSRF surface), and supports .xlsx
 * spreadsheets in the browser without requiring Electron Desktop.
 */
const https = require("https");
const { parseXlsxBuffer } = require("../electron/access");

const ALLOWED_SHOTGUN_ORIGINS = new Set([
  "https://smartboard-api.shotgun.live",
  "https://api.shotgun.live"
]);

const MAX_SPREADSHEET_BYTES = 10 * 1024 * 1024; // 10 MB

function buildSafeShotgunUrl({
  baseUrl = "https://smartboard-api.shotgun.live",
  path: reqPath = "",
  query = {},
  apiKey = ""
} = {}) {
  let cleanBase = String(baseUrl || "https://smartboard-api.shotgun.live").trim().replace(/\/+$/, "");
  const cleanPath = String(reqPath || "").trim();

  if (!cleanPath.startsWith("/") || cleanPath.startsWith("//") || cleanPath.includes("\\") || cleanPath.includes("..") || /[\r\n\0]/.test(cleanPath)) {
    return { ok: false, status: 400, error: "Caminho da API Shotgun inválido." };
  }

  // Smartboard endpoints (/api/shotgun/...) live on smartboard-api.shotgun.live
  if (cleanPath.startsWith("/api/shotgun/") && cleanBase === "https://api.shotgun.live") {
    cleanBase = "https://smartboard-api.shotgun.live";
  }

  if (!ALLOWED_SHOTGUN_ORIGINS.has(cleanBase)) {
    return { ok: false, status: 400, error: "Host Shotgun não permitido." };
  }

  let url;
  try {
    url = new URL(cleanPath, cleanBase);
  } catch (_) {
    return { ok: false, status: 400, error: "URL Shotgun inválida." };
  }

  if (url.protocol !== "https:" || !ALLOWED_SHOTGUN_ORIGINS.has(url.origin) || url.username || url.password) {
    return { ok: false, status: 400, error: "Host Shotgun não permitido." };
  }

  if (query && typeof query === "object" && !Array.isArray(query)) {
    let count = 0;
    for (const [k, v] of Object.entries(query)) {
      if (count >= 20) break;
      if (typeof k !== "string" || !k || k.length > 64) continue;
      if (v !== undefined && v !== null && v !== "") {
        url.searchParams.set(k, String(v).slice(0, 512));
        count++;
      }
    }
  }

  const key = String(apiKey || "").trim();
  if (key && !url.searchParams.has("key")) {
    url.searchParams.set("key", key);
  }

  return { ok: true, url: url.toString(), safeEndpoint: `${url.origin}${url.pathname}` };
}

function httpsJsonRequest(fullUrl, { method = "GET", headers = {} } = {}) {
  return new Promise((resolve) => {
    try {
      const u = new URL(fullUrl);
      if (u.protocol !== "https:" || !ALLOWED_SHOTGUN_ORIGINS.has(u.origin)) {
        return resolve({ ok: false, status: 400, data: null, error: "Host Shotgun não permitido." });
      }
      const req = https.request({
        hostname: u.hostname,
        port: 443,
        path: u.pathname + u.search,
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": "STAGE-OS/1.6",
          ...headers
        },
        timeout: 15000
      }, (res) => {
        const chunks = [];
        let totalBytes = 0;
        res.on("data", (c) => {
          totalBytes += c.length;
          if (totalBytes <= 8 * 1024 * 1024) chunks.push(c);
        });
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf-8");
          let data = null;
          try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
          const status = res.statusCode || 0;
          const ok = status >= 200 && status < 300;
          const errMsg = ok
            ? null
            : (data?.error?.message || data?.message || (status === 401
                ? "Credenciais Shotgun inválidas ou expiradas."
                : status === 403
                  ? "Sem permissão para este recurso na API Shotgun."
                  : `HTTP ${status}`));
          resolve({ ok, status, data, error: errMsg });
        });
      });
      req.on("timeout", () => {
        req.destroy();
        resolve({ ok: false, status: 408, data: null, error: "Timeout na API Shotgun." });
      });
      req.on("error", (err) => {
        resolve({ ok: false, status: 0, data: null, error: err?.message || "Erro de rede ao acessar a Shotgun." });
      });
      req.end();
    } catch (_) {
      resolve({ ok: false, status: 400, data: null, error: "URL Shotgun inválida." });
    }
  });
}

async function proxyShotgunRequest(params = {}, transport = httpsJsonRequest) {
  const method = String(params.method || "GET").toUpperCase();
  if (method !== "GET") {
    return { ok: false, status: 405, data: null, error: "Apenas consultas GET são permitidas no proxy Shotgun." };
  }
  const built = buildSafeShotgunUrl(params);
  if (!built.ok) {
    return { ok: false, status: built.status || 400, data: null, error: built.error };
  }
  return transport(built.url, { method: "GET" });
}

function parseUploadedSpreadsheet({ name = "", dataBase64 = "", text = "" } = {}) {
  const cleanName = String(name || "").toLowerCase();
  const b64 = String(dataBase64 || "").replace(/^data:[^;]+;base64,/, "");

  if (b64) {
    const estimatedBytes = Math.floor((b64.length * 3) / 4);
    if (estimatedBytes > MAX_SPREADSHEET_BYTES) {
      return { ok: false, reason: "Planilha excede o limite máximo de 10 MB." };
    }
  }

  const buf = b64
    ? Buffer.from(b64, "base64")
    : Buffer.from(String(text || ""), "utf8");

  if (buf.length > MAX_SPREADSHEET_BYTES) {
    return { ok: false, reason: "Planilha excede o limite máximo de 10 MB." };
  }

  const isZipMagic = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  if (isZipMagic || /\.xlsx$/.test(cleanName)) {
    try {
      const parsed = parseXlsxBuffer(buf, { maxRows: 5000 });
      return { ok: true, format: "xlsx", rows: parsed.rows };
    } catch (err) {
      if (!text) {
        return { ok: false, reason: err?.message || "Não foi possível ler o arquivo XLSX." };
      }
    }
  }

  const raw = text || buf.toString("utf8");
  const delimiter = raw.includes("\t") ? "\t" : (raw.includes(";") ? ";" : ",");
  const rows = String(raw || "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .slice(0, 5000)
    .map((line) => line.split(delimiter).map((cell) => cell.trim().replace(/^"|"$/g, "")));
  return { ok: true, format: "csv", rows };
}

module.exports = {
  ALLOWED_SHOTGUN_ORIGINS,
  buildSafeShotgunUrl,
  proxyShotgunRequest,
  parseUploadedSpreadsheet
};
