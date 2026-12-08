const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const zlib = require("node:zlib");

const {
  getSecurityHeaders,
  createRateLimiter,
  negotiateEncoding,
  serveCompressedStatic
} = require("./http-hardening");

test("getSecurityHeaders sets safe defaults and iframe-compatible CSP on HTML", () => {
  const htmlHeaders = getSecurityHeaders({ isHtml: true });
  assert.equal(htmlHeaders["X-Content-Type-Options"], "nosniff");
  assert.equal(htmlHeaders["Referrer-Policy"], "strict-origin-when-cross-origin");
  assert.ok(htmlHeaders["Content-Security-Policy"].includes("default-src 'self'"));
  assert.equal(htmlHeaders["X-Frame-Options"], undefined);

  const apiHeaders = getSecurityHeaders({ isHtml: false });
  assert.equal(apiHeaders["X-Content-Type-Options"], "nosniff");
  assert.equal(apiHeaders["Content-Security-Policy"], undefined);
});

test("createRateLimiter allows up to maxRequests and returns retryAfterSec when exceeded", async () => {
  const limiter = createRateLimiter({ windowMs: 120, maxRequests: 3 });
  assert.equal(limiter.check("127.0.0.1").allowed, true);
  assert.equal(limiter.check("127.0.0.1").allowed, true);
  assert.equal(limiter.check("127.0.0.1").allowed, true);

  const blocked = limiter.check("127.0.0.1");
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1);

  // Separate key unaffected
  assert.equal(limiter.check("10.0.0.2").allowed, true);

  // Window expiration allows requests again
  await new Promise(r => setTimeout(r, 140));
  assert.equal(limiter.check("127.0.0.1").allowed, true);
});

test("negotiateEncoding prefers br over gzip for text assets and skips binary formats", () => {
  assert.equal(negotiateEncoding("gzip, deflate, br", ".js"), "br");
  assert.equal(negotiateEncoding("gzip, deflate", ".css"), "gzip");
  assert.equal(negotiateEncoding("gzip, br", ".png"), null);
  assert.equal(negotiateEncoding("", ".html"), null);
});

test("serveCompressedStatic serves Brotli/Gzip, weak ETag, and 304 Not Modified", async () => {
  const indexPath = path.join(__dirname, "..", "src", "index.html");
  const server = http.createServer((req, res) => {
    serveCompressedStatic(req, res, indexPath, {
      contentType: "text/html; charset=utf-8",
      cacheControl: "no-store",
      isHtml: true
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const first = await new Promise((resolve, reject) => {
      const req = http.get({
        hostname: "127.0.0.1",
        port,
        path: "/",
        headers: { "Accept-Encoding": "gzip" }
      }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on("error", reject);
    });

    assert.equal(first.status, 200);
    assert.equal(first.headers["content-encoding"], "gzip");
    assert.ok(first.headers.etag);
    const decoded = zlib.gunzipSync(first.body).toString("utf-8");
    assert.ok(decoded.includes("STAGE//OS"));

    const second = await new Promise((resolve, reject) => {
      const req = http.get({
        hostname: "127.0.0.1",
        port,
        path: "/",
        headers: {
          "Accept-Encoding": "gzip",
          "If-None-Match": first.headers.etag
        }
      }, (res) => {
        res.resume();
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers }));
      });
      req.on("error", reject);
    });

    assert.equal(second.status, 304);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
