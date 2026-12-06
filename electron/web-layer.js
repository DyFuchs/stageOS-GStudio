/**
 * STAGE//OS — HTTP do servidor único (v1.6)
 * Serve o app em /, exige sessão, troca o token do convite por cookie,
 * autentica login/senha e entrega anexos por /files/:id.
 */
const fs = require("fs");
const path = require("path");
const { createAccessStore, serveFile, loginPageHtml } = require("./access");

let store = null;

function getAccessStore(baseDir) {
  if (!store && baseDir) store = createAccessStore(baseDir);
  return store;
}

function readBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("Corpo da requisição muito grande."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(data));
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // Electron/CLI e navegação direta
  try {
    return new URL(origin).host === req.headers.host;
  } catch (_) {
    return false;
  }
}

function redirect(res, location) {
  res.writeHead(302, { Location: location, "Cache-Control": "no-store" });
  res.end();
}

function isSecure(req) {
  return String(req.headers["x-forwarded-proto"] || "").includes("https");
}

async function handleWebRequest(req, res, ctx = {}) {
  const access = ctx.access || getAccessStore(ctx.baseDir);
  if (!access) {
    res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("STAGE//OS: armazenamento de acesso indisponível.");
    return;
  }

  let url;
  try {
    url = new URL(req.url || "/", "http://127.0.0.1");
  } catch (_) {
    res.writeHead(400); res.end("Bad request"); return;
  }
  const pathname = decodeURIComponent(url.pathname || "/");
  const method = String(req.method || "GET").toUpperCase();
  const cookies = access.parseCookies(req.headers.cookie);
  const session = access.verifySession(cookies[access.COOKIE_NAME]);
  const hasUsers = access.countUsers() > 0;

  if (pathname === "/api/health") {
    return json(res, 200, { ok: true, service: "STAGE//OS", room: ctx.room || "", authenticated: Boolean(session) });
  }

  if (pathname === "/login" && method === "GET") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(loginPageHtml({ hasUsers, error: url.searchParams.get("e") || "" }));
    return;
  }

  if (pathname === "/join" && method === "GET") {
    const token = String(url.searchParams.get("token") || "").trim();
    // A senha do link vai no fragmento: nunca é enviada de novo ao servidor nem fica no histórico/log.
    const pwd = String(url.searchParams.get("pwd") || "");
    const target = "/" + (pwd ? "#pwd=" + encodeURIComponent(pwd) : "");
    if (session) return redirect(res, target);
    if (token && ctx.participantToken && token === ctx.participantToken) {
      const user = access.listUsers()[0]?.username || "convidado";
      const cookie = access.createSession(user, ctx.room || "");
      res.writeHead(302, {
        "Set-Cookie": access.sessionCookie(cookie, isSecure(req)),
        Location: target,
        "Cache-Control": "no-store"
      });
      res.end();
      return;
    }
    return redirect(res, "/login?e=" + encodeURIComponent("Link de convite inválido ou expirado."));
  }

  if (pathname === "/api/login" && method === "POST") {
    if (!sameOrigin(req)) return json(res, 403, { ok: false, reason: "Origem não autorizada." });
    if (!hasUsers) return json(res, 409, { ok: false, reason: "Nenhuma conta de acesso criada no app Desktop." });
    let body = {};
    try {
      body = JSON.parse(await readBody(req));
    } catch (_) {
      return json(res, 400, { ok: false, reason: "Requisição inválida." });
    }
    const ip = req.socket?.remoteAddress || "local";
    const result = access.verifyUser(body.username, body.password, ip);
    if (!result.ok) {
      return json(res, result.rateLimited ? 429 : 401, { ok: false, reason: result.reason });
    }
    const cookie = access.createSession(result.user.username, ctx.room || "");
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Set-Cookie": access.sessionCookie(cookie, isSecure(req)),
      "Cache-Control": "no-store"
    });
    res.end(JSON.stringify({ ok: true, user: result.user.username }));
    return;
  }

  if (pathname === "/api/logout") {
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Set-Cookie": access.clearCookie(),
      "Cache-Control": "no-store"
    });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (pathname === "/api/session") {
    if (!session) return json(res, 401, { authenticated: false });
    return json(res, 200, { authenticated: true, user: session.u, room: ctx.room || session.r || "" });
  }

  if (pathname.startsWith("/files/")) {
    if (!session) return json(res, 401, { ok: false, reason: "Sessão necessária." });
    const id = pathname.slice("/files/".length).split("/")[0];
    const attachment = access.getAttachment(id);
    if (!attachment) return json(res, 404, { ok: false, reason: "Arquivo não encontrado." });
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
    return json(res, 404, { ok: false, reason: "Rota não encontrada." });
  }

  // Estático: exige sessão. Sem sessão, apenas /login (inline) é acessível.
  if (!session) return redirect(res, "/login");

  const srcDir = ctx.srcDir || path.resolve(__dirname, "..", "src");
  let relPath = pathname;
  if (relPath === "/" || relPath === "") relPath = "/index.html";
  const safe = path.normalize(relPath).replace(/^(\.\.[/\\])+/, "").replace(/^[/\\]+/, "");
  let fullPath = path.resolve(srcDir, safe);
  if (!fullPath.startsWith(srcDir + path.sep) && fullPath !== srcDir) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }
  if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    fullPath = path.join(srcDir, "index.html");
  }

  const boot = {
    room: ctx.room || "",
    wsToken: ctx.participantToken || "",
    // A senha vem do link de convite (o Host decide se ela entra no link).
    password: String(url.searchParams.get("pwd") || ""),
    user: session.u || "convidado",
    serverPort: ctx.port || 8787,
    external: true
  };
  serveFile(res, fullPath, {
    inject: `window.__STAGEOS_BOOT__ = ${JSON.stringify(boot)};`
  });
}

module.exports = { handleWebRequest, getAccessStore };
