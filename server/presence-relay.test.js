const test = require("node:test");
const assert = require("node:assert/strict");
const {
  isValidPresenceId,
  sanitizePresencePayload,
  decodeJwtUidUnsafe,
  createPresenceHub
} = require("./presence-relay.js");

function makeFakeWs() {
  return {
    readyState: 1,
    sent: [],
    send(raw) {
      this.sent.push(JSON.parse(raw));
    }
  };
}

test("isValidPresenceId allows safe IDs and rejects traversal or injection chars", () => {
  assert.equal(isValidPresenceId("proj-123_abc"), true);
  assert.equal(isValidPresenceId("../secret"), false);
  assert.equal(isValidPresenceId("proj with spaces"), false);
  assert.equal(isValidPresenceId(""), false);
});

test("sanitizePresencePayload clamps cursor coordinates and bounds strings", () => {
  const out = sanitizePresencePayload(
    {
      displayName: "A".repeat(300),
      color: "javascript:alert(1)",
      cursorX: 99,
      cursorY: -50,
      selectionText: "x".repeat(200),
      targetId: "t".repeat(300)
    },
    { uid: "user_1", sessionId: "sess_1", nowMs: 12345 }
  );
  assert.equal(out.displayName.length, 120);
  assert.equal(out.color, "#00f0b5");
  assert.equal(out.cursorX, 2);
  assert.equal(out.cursorY, -1);
  assert.equal(out.selectionText.length, 64);
  assert.equal(out.targetId.length, 160);
  assert.equal(out.lastPingMs, 12345);
});

test("decodeJwtUidUnsafe extracts valid non-expired uid and rejects expired or malformed tokens", () => {
  const header = Buffer.from(JSON.stringify({ alg: "RS256" })).toString("base64url");
  const validBody = Buffer.from(JSON.stringify({ user_id: "uid_abc123", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
  assert.equal(decodeJwtUidUnsafe(`${header}.${validBody}.sig`), "uid_abc123");

  const expiredBody = Buffer.from(JSON.stringify({ user_id: "uid_abc123", exp: 1000 })).toString("base64url");
  assert.equal(decodeJwtUidUnsafe(`${header}.${expiredBody}.sig`), null);
  assert.equal(decodeJwtUidUnsafe("not-a-jwt"), null);
});

test("createPresenceHub denies unauthorized join and enforces zero-peer idle gating when alone", async () => {
  const hub = createPresenceHub({
    verifyMembership: async ({ idToken }) => {
      if (idToken === "tok-alice") return { ok: true, uid: "uid-alice", role: "owner" };
      if (idToken === "tok-bob") return { ok: true, uid: "uid-bob", role: "editor" };
      return { ok: false, reason: "Unauthorized" };
    }
  });

  // Unauthorized rejected
  const wsBad = makeFakeWs();
  const badRes = await hub.joinRoom({ ws: wsBad, projectId: "proj-1", sessionId: "s-bad", idToken: "forged" });
  assert.equal(badRes.ok, false);
  assert.equal(wsBad.sent[0].type, "cloud-presence-error");

  // Alice joins alone -> otherPeerCount === 0
  const wsAlice = makeFakeWs();
  const resA = await hub.joinRoom({
    ws: wsAlice,
    projectId: "proj-1",
    sessionId: "s-alice",
    idToken: "tok-alice",
    profile: { displayName: "Alice", color: "#00f0b5", activeModule: "tasks" }
  });
  assert.equal(resA.ok, true);
  assert.equal(resA.otherPeerCount, 0);
  assert.equal(wsAlice.sent[0].type, "cloud-presence-joined");
  assert.equal(wsAlice.sent[0].otherPeerCount, 0);

  // Alice sends cursor while alone -> 0 broadcasts
  const aloneUpdate = hub.updatePresence({ ws: wsAlice, payload: { cursorX: 0.4, cursorY: 0.5 } });
  assert.equal(aloneUpdate.ok, true);
  assert.equal(aloneUpdate.broadcasted, 0);

  // Bob joins -> both Alice and Bob receive peerCount=2, otherPeerCount=1
  const wsBob = makeFakeWs();
  const resB = await hub.joinRoom({
    ws: wsBob,
    projectId: "proj-1",
    sessionId: "s-bob",
    idToken: "tok-bob",
    profile: { displayName: "Bob", color: "#ff2a85", activeModule: "finance" }
  });
  assert.equal(resB.ok, true);
  assert.equal(resB.otherPeerCount, 1);
  assert.equal(wsAlice.sent[wsAlice.sent.length - 1].type, "cloud-presence-peers");
  assert.equal(wsAlice.sent[wsAlice.sent.length - 1].otherPeerCount, 1);

  // Alice sends cursor -> Bob receives delta immediately
  const liveUpdate = hub.updatePresence({ ws: wsAlice, payload: { cursorX: 0.72, cursorY: 0.31, targetId: "task-T1" } });
  assert.equal(liveUpdate.ok, true);
  assert.equal(liveUpdate.broadcasted, 1);
  const bobMsg = wsBob.sent[wsBob.sent.length - 1];
  assert.equal(bobMsg.type, "cloud-presence-delta");
  assert.equal(bobMsg.entry.cursorX, 0.72);
  assert.equal(bobMsg.entry.targetId, "task-T1");

  // Bob leaves -> Alice immediately notified otherPeerCount === 0
  hub.leaveRoom(wsBob);
  const aliceAfterLeave = wsAlice.sent[wsAlice.sent.length - 1];
  assert.equal(aliceAfterLeave.type, "cloud-presence-peers");
  assert.equal(aliceAfterLeave.otherPeerCount, 0);
});

test("createPresenceHub enforces per-socket rate limiting", async () => {
  let fakeNow = 10000;
  const hub = createPresenceHub({
    verifyMembership: async () => ({ ok: true, uid: "uid-1", role: "owner" }),
    now: () => fakeNow,
    maxRatePerSec: 3
  });
  const ws = makeFakeWs();
  await hub.joinRoom({ ws, projectId: "proj-rl", sessionId: "s1", idToken: "t" });

  assert.equal(hub.updatePresence({ ws, payload: { cursorX: 0.1 } }).ok, true);
  assert.equal(hub.updatePresence({ ws, payload: { cursorX: 0.2 } }).ok, true);
  assert.equal(hub.updatePresence({ ws, payload: { cursorX: 0.3 } }).ok, true);
  const fourth = hub.updatePresence({ ws, payload: { cursorX: 0.4 } });
  assert.equal(fourth.ok, false);
  assert.equal(fourth.reason, "Rate limited");

  // Next second window resets cleanly
  fakeNow += 1050;
  assert.equal(hub.updatePresence({ ws, payload: { cursorX: 0.5 } }).ok, true);
});

test("createWebServer live WebSocket relay authenticates, gates solo traffic, relays 2-peer deltas, and reports health stats", async () => {
  const WebSocket = require("ws");
  const { createWebServer } = require("./web-server.js");

  const srv = createWebServer({
    port: 0,
    host: "127.0.0.1",
    verifyPresenceMembership: async ({ projectId, idToken }) => {
      if (projectId === "proj-live" && idToken === "tok-a") return { ok: true, uid: "uid-a", role: "owner" };
      if (projectId === "proj-live" && idToken === "tok-b") return { ok: true, uid: "uid-b", role: "editor" };
      return { ok: false, reason: "Acesso negado" };
    }
  });

  await srv.start();
  const port = srv.httpServer.address().port;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  const nextMsg = (ws, predicate = () => true, timeoutMs = 2000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.off("message", onMsg);
        reject(new Error("Timed out waiting for WebSocket message"));
      }, timeoutMs);
      function onMsg(raw) {
        const parsed = JSON.parse(String(raw));
        if (predicate(parsed)) {
          clearTimeout(timer);
          ws.off("message", onMsg);
          resolve(parsed);
        }
      }
      ws.on("message", onMsg);
    });

  const openWs = () =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      ws.once("open", () => resolve(ws));
      ws.once("error", reject);
    });

  const clients = [];
  try {
    // 1) Unauthorized client is rejected
    const bad = await openWs();
    clients.push(bad);
    const badErrP = nextMsg(bad, (m) => m.type === "cloud-presence-error");
    bad.send(JSON.stringify({ type: "cloud-presence-join", projectId: "proj-live", sessionId: "s-bad", idToken: "nope" }));
    const badErr = await badErrP;
    assert.equal(badErr.type, "cloud-presence-error");

    // 2) Alice joins alone -> otherPeerCount === 0
    const alice = await openWs();
    clients.push(alice);
    const aliceJoinedP = nextMsg(alice, (m) => m.type === "cloud-presence-joined");
    alice.send(JSON.stringify({
      type: "cloud-presence-join",
      projectId: "proj-live",
      sessionId: "s-alice",
      idToken: "tok-a",
      profile: { displayName: "Alice", color: "#00f0b5", activeModule: "tasks" }
    }));
    const aliceJoined = await aliceJoinedP;
    assert.equal(aliceJoined.otherPeerCount, 0);
    assert.equal(aliceJoined.peerCount, 1);

    // 3) Bob joins -> Alice gets cloud-presence-peers (otherPeerCount === 1)
    const bob = await openWs();
    clients.push(bob);
    const aliceWakeP = nextMsg(alice, (m) => m.type === "cloud-presence-peers" && m.otherPeerCount === 1);
    const bobJoinedP = nextMsg(bob, (m) => m.type === "cloud-presence-joined");
    bob.send(JSON.stringify({
      type: "cloud-presence-join",
      projectId: "proj-live",
      sessionId: "s-bob",
      idToken: "tok-b",
      profile: { displayName: "Bob", color: "#ff2a85", activeModule: "calendar" }
    }));
    const [aliceWake, bobJoined] = await Promise.all([aliceWakeP, bobJoinedP]);
    assert.equal(aliceWake.peerCount, 2);
    assert.equal(bobJoined.otherPeerCount, 1);

    // 4) Health endpoint reflects 1 active room & 2 peers
    const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.presence.roomCount, 1);
    assert.equal(health.presence.totalPeers, 2);

    // 5) Alice moves cursor & highlights task -> Bob receives delta
    const bobDeltaP = nextMsg(bob, (m) => m.type === "cloud-presence-delta" && m.entry?.sessionId === "s-alice");
    alice.send(JSON.stringify({
      type: "cloud-presence-update",
      payload: { cursorX: 0.45, cursorY: 0.62, targetId: "task-42", activeModule: "tasks" }
    }));
    const bobDelta = await bobDeltaP;
    assert.equal(bobDelta.entry.cursorX, 0.45);
    assert.equal(bobDelta.entry.targetId, "task-42");

    // 6) Bob disconnects -> Alice immediately returns to otherPeerCount === 0
    const aliceAloneP = nextMsg(alice, (m) => m.type === "cloud-presence-peers" && m.otherPeerCount === 0);
    bob.close();
    const aliceAlone = await aliceAloneP;
    assert.equal(aliceAlone.peerCount, 1);
    assert.equal(aliceAlone.otherPeerCount, 0);
  } finally {
    for (const ws of clients) {
      try { ws.close(); } catch (_) {}
    }
    await srv.close();
  }
});
