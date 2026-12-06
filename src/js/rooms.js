/**
 * STAGE//OS — Links de sala (v1.6)
 * Um único campo "Link" reúne endereço + token + sala (+ senha opcional).
 * Formatos aceitos:
 *   stageos://join?ws=ws://IP:8787&room=sala&token=...&pwd=...
 *   https://xxx.trycloudflare.com/join?room=sala&token=...
 *   ws://127.0.0.1:8787;room=sala;token=...
 *   {"ws":"ws://...","room":"...","token":"..."}
 */
import { store } from "./store.js";

export function normalizeWsUrl(raw) {
  let value = String(raw || "").trim();
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) {
    value = value.replace(/^http/i, "ws").replace(/\/+$/, "");
    if (!/\/ws$/i.test(value)) value += "/ws";
    return value;
  }
  if (/^wss?:\/\//i.test(value)) {
    return value.replace(/\/+$/, "").replace(/\/ws$/i, "/ws");
  }
  if (/^[a-z0-9.-]+(:\d+)?(\/|$)/i.test(value)) {
    return `ws://${value.replace(/\/+$/, "")}`;
  }
  return "";
}

function readQuery(str) {
  const out = {};
  String(str || "").split(/[&;]/).forEach(part => {
    if (!part) return;
    const idx = part.indexOf("=");
    const key = decodeURIComponent((idx >= 0 ? part.slice(0, idx) : part).trim());
    const val = idx >= 0 ? decodeURIComponent(part.slice(idx + 1).trim()) : "";
    if (key) out[key] = val;
  });
  return out;
}

export function parseJoinLink(raw) {
  const text = String(raw || "").trim();
  if (!text) return { ok: false, reason: "Cole o link de entrada fornecido pelo Host." };

  if (text.startsWith("{")) {
    try {
      const j = JSON.parse(text);
      const ws = normalizeWsUrl(j.ws || j.url || j.host || "");
      if (!ws) return { ok: false, reason: "JSON sem endereço ws válido." };
      return {
        ok: true,
        ws,
        room: String(j.room || j.sala || "sala-producao"),
        token: String(j.token || ""),
        password: String(j.password || j.pwd || ""),
        hostId: String(j.hostId || ""),
        name: String(j.name || "")
      };
    } catch (err) {
      return { ok: false, reason: `JSON inválido: ${err?.message || "erro"}` };
    }
  }

  // ws=...;room=...;token=...
  if (/^ws=/i.test(text) || /;\s*room=/i.test(text)) {
    const q = readQuery(text.replace(/^\?/, ""));
    const ws = normalizeWsUrl(q.ws || q.url || "");
    if (!ws) return { ok: false, reason: "Link sem endereço ws." };
    return {
      ok: true,
      ws,
      room: String(q.room || q.sala || "sala-producao"),
      token: String(q.token || ""),
      password: String(q.pwd || q.password || ""),
      hostId: String(q.hostId || ""),
      name: String(q.name || "")
    };
  }

  let parsed = null;
  try {
    parsed = new URL(text);
  } catch (_) {
    return { ok: false, reason: "Link inválido. Use o link completo copiado do Host." };
  }

  if (parsed.protocol === "stageos:" || parsed.protocol === "stageos-join:") {
    const q = {};
    parsed.searchParams.forEach((v, k) => { q[k] = v; });
    const ws = normalizeWsUrl(q.ws || q.url || "");
    if (!ws) return { ok: false, reason: "Link sem endereço ws." };
    return {
      ok: true,
      ws,
      room: String(q.room || q.sala || "sala-producao"),
      token: String(q.token || ""),
      password: String(q.pwd || q.password || ""),
      hostId: String(q.hostId || ""),
      name: String(q.name || "")
    };
  }

  if (parsed.protocol === "http:" || parsed.protocol === "https:") {
    // Link externo do túnel: o WS é a mesma origem, caminho /ws.
    const ws = `${parsed.protocol === "https:" ? "wss:" : "ws:"}//${parsed.host}/ws`;
    return {
      ok: true,
      ws,
      room: String(parsed.searchParams.get("room") || "sala-producao"),
      token: String(parsed.searchParams.get("token") || ""),
      password: String(parsed.searchParams.get("pwd") || parsed.searchParams.get("password") || ""),
      hostId: String(parsed.searchParams.get("hostId") || ""),
      name: String(parsed.searchParams.get("name") || ""),
      external: true
    };
  }

  return { ok: false, reason: `Protocolo não suportado (${parsed.protocol}).` };
}

export function buildJoinLink({ ws, room, token, password = "", hostId = "", name = "" }) {
  const q = new URLSearchParams();
  q.set("ws", normalizeWsUrl(ws));
  q.set("room", room || "sala-producao");
  if (token) q.set("token", token);
  if (password) q.set("pwd", password);
  if (hostId) q.set("hostId", hostId);
  if (name) q.set("name", name);
  return `stageos://join?${q.toString()}`;
}

export function buildExternalLink({ publicUrl, room, token, password = "", hostId = "" }) {
  if (!publicUrl) return "";
  const base = String(publicUrl).replace(/\/+$/, "");
  const q = new URLSearchParams();
  q.set("room", room || "sala-producao");
  if (token) q.set("token", token);
  if (password) q.set("pwd", password);
  if (hostId) q.set("hostId", hostId);
  return `${base}/join?${q.toString()}`;
}

export function saveRoomFromLink(parsed, extra = {}) {
  if (!parsed?.ok) return null;
  return store.saveRoom({
    ws: parsed.ws,
    room: parsed.room,
    name: extra.name || parsed.name || parsed.room,
    token: parsed.token,
    password: parsed.password,
    hostId: parsed.hostId
  });
}

export function getSavedRooms() {
  return [...(store.state.rooms || [])].sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
}
