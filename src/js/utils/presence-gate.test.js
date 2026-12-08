import test from "node:test";
import assert from "node:assert/strict";
import {
  shouldEmitPresence,
  computeOtherPeerCount,
  buildPresenceWsUrl
} from "./presence-gate.js";

test("shouldEmitPresence blocks all traffic when user is alone (otherPeerCount === 0)", () => {
  assert.equal(
    shouldEmitPresence({ hasUser: true, hasLiveProject: true, wsReady: true, otherPeerCount: 0, kind: "cursor" }),
    false
  );
  assert.equal(
    shouldEmitPresence({ hasUser: true, hasLiveProject: true, wsReady: true, otherPeerCount: 0, kind: "focus" }),
    false
  );
  assert.equal(
    shouldEmitPresence({ hasUser: true, hasLiveProject: true, wsReady: true, otherPeerCount: 0, kind: "window" }),
    false
  );
});

test("shouldEmitPresence allows traffic only when authenticated, connected, and >= 1 other peer is online", () => {
  assert.equal(
    shouldEmitPresence({ hasUser: true, hasLiveProject: true, wsReady: true, otherPeerCount: 1, kind: "cursor" }),
    true
  );
  assert.equal(
    shouldEmitPresence({ hasUser: true, hasLiveProject: true, wsReady: false, otherPeerCount: 2, kind: "cursor" }),
    false
  );
  assert.equal(
    shouldEmitPresence({ hasUser: false, hasLiveProject: true, wsReady: true, otherPeerCount: 2, kind: "focus" }),
    false
  );
});

test("computeOtherPeerCount excludes self sessionId", () => {
  const peers = [
    { sessionId: "me" },
    { sessionId: "peer-1" },
    { sessionId: "peer-2" }
  ];
  assert.equal(computeOtherPeerCount(peers, "me"), 2);
  assert.equal(computeOtherPeerCount([{ sessionId: "me" }], "me"), 0);
});

test("buildPresenceWsUrl uses wss on https and ws on http", () => {
  assert.equal(buildPresenceWsUrl({ protocol: "https:", host: "app.example.com" }), "wss://app.example.com/ws");
  assert.equal(buildPresenceWsUrl({ protocol: "http:", host: "localhost:3000" }), "ws://localhost:3000/ws");
});
