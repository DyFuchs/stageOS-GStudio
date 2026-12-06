const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const WebSocket = require("ws");
const { createWebServer, resolveSafePath } = require("./web-server");

test("resolveSafePath blocks path traversal attempts", () => {
  const base = path.resolve(__dirname, "..", "src");
  assert.equal(resolveSafePath(base, "/../package.json"), null);
  assert.equal(resolveSafePath(base, "../../etc/passwd"), null);
  assert.equal(resolveSafePath(base, "/js/app.js"), path.join(base, "js", "app.js"));
});

test("web server serves SPA, health/session APIs, and 404 for missing assets", async () => {
  const srv = createWebServer({ port: 0, host: "127.0.0.1", silent: true });
  const info = await srv.start();
  const baseUrl = `http://127.0.0.1:${info.port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.service, "STAGE//OS");

    const sessionRes = await fetch(`${baseUrl}/api/session`);
    assert.equal(sessionRes.status, 200);
    const session = await sessionRes.json();
    assert.equal(session.authenticated, true);
    assert.equal(session.room, info.room);

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /STAGE\/\/OS/);
    assert.match(html, /window\.__STAGEOS_BOOT__/);

    const missingJs = await fetch(`${baseUrl}/js/does-not-exist.js`);
    assert.equal(missingJs.status, 404);
  } finally {
    await srv.close();
  }
});

test("WebSocket collab authenticates, joins room, rejects bad token, and broadcasts state", async () => {
  const srv = createWebServer({ port: 0, host: "127.0.0.1", silent: true });
  const info = await srv.start();
  const wsUrl = `ws://127.0.0.1:${info.port}/ws`;

  const nextMsg = (ws) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("WS message timeout")), 3000);
      ws.once("message", (buf) => {
        clearTimeout(t);
        resolve(JSON.parse(buf.toString()));
      });
    });

  try {
    // 1. Invalid token is rejected
    const badWs = new WebSocket(wsUrl);
    await new Promise((r) => badWs.once("open", r));
    badWs.send(JSON.stringify({ type: "auth", token: "wrong-token", room: info.room }));
    const errMsg = await nextMsg(badWs);
    assert.equal(errMsg.type, "auth-error");
    badWs.close();

    // 2. Two valid clients authenticate, join, and sync projects
    const c1 = new WebSocket(wsUrl);
    const c2 = new WebSocket(wsUrl);
    await Promise.all([
      new Promise((r) => c1.once("open", r)),
      new Promise((r) => c2.once("open", r))
    ]);

    c1.send(JSON.stringify({ type: "auth", token: info.participantToken, room: info.room }));
    assert.equal((await nextMsg(c1)).type, "auth-ok");
    c1.send(JSON.stringify({ type: "join", senderId: "peer-1", room: info.room }));
    assert.equal((await nextMsg(c1)).type, "join-ok");

    c2.send(JSON.stringify({ type: "auth", token: info.participantToken, room: info.room }));
    assert.equal((await nextMsg(c2)).type, "auth-ok");
    const c1SeesJoin = nextMsg(c1);
    c2.send(JSON.stringify({ type: "join", senderId: "peer-2", room: info.room }));
    assert.equal((await nextMsg(c2)).type, "join-ok");
    assert.equal((await c1SeesJoin).type, "join");

    const c2ReceivesSync = nextMsg(c2);
    c1.send(JSON.stringify({
      type: "sync-projects",
      senderId: "peer-1",
      projects: [{ id: "p1", name: "Festival Demo" }],
      activeProjectId: "p1"
    }));
    const synced = await c2ReceivesSync;
    assert.equal(synced.type, "sync-projects");
    assert.equal(synced.projects[0].name, "Festival Demo");

    c1.close();
    c2.close();
  } finally {
    await srv.close();
  }
});
