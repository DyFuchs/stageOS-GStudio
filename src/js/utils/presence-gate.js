/**
 * Pure client-side presence emission gate.
 * Prevents sending any cursor, highlight, text-selection, or window-state
 * traffic when the user is alone in a shared project (otherPeerCount === 0).
 */

export function shouldEmitPresence({
  hasUser = false,
  hasLiveProject = false,
  wsReady = false,
  otherPeerCount = 0,
  kind = "cursor"
} = {}) {
  if (!hasUser || !hasLiveProject || !wsReady) return false;
  if (Number(otherPeerCount) <= 0) return false;
  return kind === "cursor" || kind === "focus" || kind === "window" || kind === "call-here" || kind === "sync";
}

export function computeOtherPeerCount(peers = [], mySessionId = "") {
  if (!Array.isArray(peers)) return 0;
  let count = 0;
  for (const p of peers) {
    if (p && p.sessionId && p.sessionId !== mySessionId) count += 1;
  }
  return count;
}

export function buildPresenceWsUrl({ protocol = "http:", host = "localhost:3000" } = {}) {
  const wsProto = protocol === "https:" ? "wss:" : "ws:";
  return `${wsProto}//${host}/ws`;
}
