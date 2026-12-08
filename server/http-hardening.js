/**
 * STAGE//OS — HTTP Hardening, Rate Limiting, ETag & Brotli/Gzip Static Compression
 * Zero-dependency Node.js module used by server/web-server.js and unit-tested cleanly.
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const MIME_MAP = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8"
};

const COMPRESSIBLE_EXTS = new Set([".html", ".js", ".mjs", ".css", ".json", ".webmanifest", ".svg", ".txt"]);

function getSecurityHeaders({ isHtml = false } = {}) {
  const headers = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()"
  };
  if (isHtml) {
    // Permissive enough for Firebase Auth/Firestore, Google Fonts, data/blob previews, and iframe preview host
    headers["Content-Security-Policy"] = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://apis.google.com https://www.gstatic.com https://accounts.google.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "img-src 'self' data: blob: https:",
      "connect-src 'self' ws: wss: http://127.0.0.1:* http://localhost:* https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com https://api.github.com https://smartboard-api.shotgun.live https://identitytoolkit.googleapis.com https://securetoken.googleapis.com",
      "frame-src 'self' https://accounts.google.com https://*.firebaseapp.com",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'"
    ].join("; ");
  }
  return headers;
}

function createRateLimiter({ windowMs = 60_000, maxRequests = 45 } = {}) {
  const buckets = new Map();

  function check(clientKey, now = Date.now()) {
    const key = String(clientKey || "unknown");
    let bucket = buckets.get(key);
    if (!bucket || now - bucket.windowStart >= windowMs) {
      bucket = { windowStart: now, count: 0 };
      buckets.set(key, bucket);
    }
    bucket.count++;
    // Opportunistic cleanup so memory stays bounded
    if (buckets.size > 500) {
      for (const [k, b] of buckets.entries()) {
        if (now - b.windowStart >= windowMs) buckets.delete(k);
      }
    }
    const remaining = Math.max(0, maxRequests - bucket.count);
    const retryAfterSec = Math.max(1, Math.ceil((bucket.windowStart + windowMs - now) / 1000));
    return {
      allowed: bucket.count <= maxRequests,
      remaining,
      limit: maxRequests,
      retryAfterSec
    };
  }

  return { check, clear: () => buckets.clear() };
}

function computeWeakEtag(stat) {
  return `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
}

function negotiateEncoding(acceptEncodingHeader = "", ext = "") {
  if (!COMPRESSIBLE_EXTS.has(ext)) return null;
  const ae = String(acceptEncodingHeader || "").toLowerCase();
  if (ae.includes("br")) return "br";
  if (ae.includes("gzip")) return "gzip";
  return null;
}

function serveCompressedStatic(req, res, filePath, { cacheControl = "no-cache" } = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
  } catch (_) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const isHtml = ext === ".html";
  const contentType = MIME_MAP[ext] || "application/octet-stream";
  const etag = computeWeakEtag(stat);
  const secHeaders = getSecurityHeaders({ isHtml });

  const baseHeaders = {
    ...secHeaders,
    "Content-Type": contentType,
    "Cache-Control": cacheControl,
    "ETag": etag,
    "Vary": "Accept-Encoding"
  };

  // Conditional GET / 304 Not Modified
  const ifNoneMatch = String(req.headers?.["if-none-match"] || "").trim();
  if (ifNoneMatch && (ifNoneMatch === etag || ifNoneMatch === "*")) {
    res.writeHead(304, baseHeaders);
    res.end();
    return;
  }

  const isHead = String(req.method || "GET").toUpperCase() === "HEAD";
  const encoding = stat.size >= 1024 ? negotiateEncoding(req.headers?.["accept-encoding"], ext) : null;

  if (encoding) {
    baseHeaders["Content-Encoding"] = encoding;
    res.writeHead(200, baseHeaders);
    if (isHead) {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    const compressor = encoding === "br"
      ? zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } })
      : zlib.createGzip({ level: 6 });
    stream.on("error", () => { if (!res.headersSent) res.writeHead(500); res.end(); });
    stream.pipe(compressor).pipe(res);
    return;
  }

  baseHeaders["Content-Length"] = stat.size;
  res.writeHead(200, baseHeaders);
  if (isHead) {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on("error", () => { if (!res.headersSent) res.writeHead(500); res.end(); });
  stream.pipe(res);
}

module.exports = {
  getSecurityHeaders,
  createRateLimiter,
  computeWeakEtag,
  negotiateEncoding,
  serveCompressedStatic
};
