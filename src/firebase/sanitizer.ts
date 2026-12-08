/**
 * STAGE//OS — Firestore Payload Sanitization & Schema Validation
 * Verbatim synchronized with firebase-blueprint.json & firestore.rules.
 */

export const BLUEPRINT_LIMITS = {
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  COLOR_PATTERN: /^#[0-9a-fA-F]{3,8}$/,
  MAX_ID_LEN: 128,
  MAX_DISPLAY_NAME_LEN: 120,
  MAX_EMAIL_LEN: 254,
  MAX_PHOTO_URL_LEN: 2048,
  MAX_COLOR_LEN: 32,
  MAX_PROJECT_NAME_LEN: 160,
  MAX_PROJECT_TYPE_LEN: 80,
  MAX_PROJECT_DATE_LEN: 40,
  MAX_PROJECT_LOCATION_LEN: 160,
  MAX_INLINE_STR_LEN: 50000
} as const;

const NESTED_ARRAY_MARKER = "__stageos_nested_array__";

export function clampString(value: unknown, maxLen: number, fallback = ""): string {
  const s = typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
  const base = s || fallback;
  return base.length > maxLen ? base.slice(0, maxLen) : base;
}

export function sanitizeId(raw: unknown, fallbackPrefix = "item"): string {
  const cleaned = String(raw || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, BLUEPRINT_LIMITS.MAX_ID_LEN);
  if (cleaned && BLUEPRINT_LIMITS.ID_PATTERN.test(cleaned)) {
    return cleaned;
  }
  const suffix = Math.random().toString(36).slice(2, 10);
  return `${fallbackPrefix}-${suffix}`.slice(0, BLUEPRINT_LIMITS.MAX_ID_LEN);
}

export function sanitizeHexColor(raw: unknown, fallback = "#00f0b5"): string {
  const candidate = String(raw || "").trim();
  if (
    candidate.length >= 4 &&
    candidate.length <= BLUEPRINT_LIMITS.MAX_COLOR_LEN &&
    BLUEPRINT_LIMITS.COLOR_PATTERN.test(candidate)
  ) {
    return candidate;
  }
  return fallback;
}

/**
 * Recursively sanitizes any JS structure into native Firestore-compatible Maps,
 * Lists, and primitives:
 * - Removes undefined properties and functions
 * - Strips large inline base64 data: URLs to protect Firestore 1MB doc limits
 * - Replaces non-finite numbers (NaN/Infinity) with 0
 * - Wraps nested arrays (unsupported natively by Firestore) with a reversible marker
 */
export function sanitizeForFirestore(value: unknown, insideArray = false, depth = 0): unknown {
  if (depth > 24) return null;
  if (value === null || value === undefined) return null;

  const t = typeof value;
  if (t === "boolean") return value;
  if (t === "number") return Number.isFinite(value) ? value : 0;
  if (t === "string") {
    const str = value as string;
    if (str.startsWith("data:") && str.length > 256) {
      return "";
    }
    return str.length > BLUEPRINT_LIMITS.MAX_INLINE_STR_LEN
      ? str.slice(0, BLUEPRINT_LIMITS.MAX_INLINE_STR_LEN)
      : str;
  }
  if (t === "function" || t === "symbol" || t === "bigint") {
    return null;
  }

  if (Array.isArray(value)) {
    const items = value
      .filter((item) => item !== undefined && typeof item !== "function")
      .map((item) => sanitizeForFirestore(item, true, depth + 1));
    if (insideArray) {
      return { [NESTED_ARRAY_MARKER]: items };
    }
    return items;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === undefined || typeof v === "function") continue;
    if (!k) continue;
    out[k] = sanitizeForFirestore(v, false, depth + 1);
  }
  return out;
}

/**
 * Restores any nested arrays wrapped by sanitizeForFirestore back to standard JS arrays.
 */
export function restoreFromFirestore(value: unknown, depth = 0): unknown {
  if (depth > 24 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => restoreFromFirestore(item, depth + 1));
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec);
    if (keys.length === 1 && keys[0] === NESTED_ARRAY_MARKER && Array.isArray(rec[NESTED_ARRAY_MARKER])) {
      return (rec[NESTED_ARRAY_MARKER] as unknown[]).map((item) => restoreFromFirestore(item, depth + 1));
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      out[k] = restoreFromFirestore(v, depth + 1);
    }
    return out;
  }
  return value;
}

export interface CompactSettings {
  theme: string;
  colorPreset: string;
  fontSize: number;
  zoom: number;
  sidebarWidth: number;
  density: string;
  activeLayoutProfile: string;
  onboardingDone: boolean;
  soundEnabled: boolean;
  overviewLayout: Record<string, unknown>;
  cardsConfig: Record<string, unknown>;
  kanbanPresets: unknown[];
}

export function extractCompactSettings(state: Record<string, any>): CompactSettings {
  const s = state?.settings || {};
  return sanitizeForFirestore({
    theme: clampString(s.theme, 24, "dark"),
    colorPreset: clampString(s.colorPreset, 40, "cyber-mint"),
    fontSize: Number.isFinite(Number(s.fontSize)) ? Number(s.fontSize) : 14,
    zoom: Number.isFinite(Number(s.zoom)) ? Number(s.zoom) : 1,
    sidebarWidth: Number.isFinite(Number(s.sidebarWidth)) ? Number(s.sidebarWidth) : 272,
    density: clampString(s.density, 24, "default"),
    activeLayoutProfile: clampString(state?.activeLayoutProfile, 64, "exec"),
    onboardingDone: Boolean(state?.onboardingDone),
    soundEnabled: s.soundEnabled !== false,
    overviewLayout: s.overviewLayout || state?.overviewLayout || {},
    cardsConfig: state?.cardsConfig || {},
    kanbanPresets: Array.isArray(state?.kanbanPresets) ? state.kanbanPresets.slice(0, 12) : []
  }) as CompactSettings;
}

export function buildUserProfileDoc(params: {
  uid: string;
  displayName?: string | null;
  email?: string | null;
  photoURL?: string | null;
  color?: string | null;
  activeProjectId?: string | null;
  settings?: Record<string, unknown>;
  createdAt?: unknown;
  updatedAt: unknown;
}): Record<string, unknown> {
  const uid = sanitizeId(params.uid, "usr");
  const rawActive = String(params.activeProjectId || "").trim();
  const activeProjectId = rawActive && BLUEPRINT_LIMITS.ID_PATTERN.test(rawActive)
    ? rawActive.slice(0, BLUEPRINT_LIMITS.MAX_ID_LEN)
    : "";

  const doc: Record<string, unknown> = {
    uid,
    displayName: clampString(params.displayName, BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LEN, "Produtor"),
    email: clampString(params.email, BLUEPRINT_LIMITS.MAX_EMAIL_LEN, ""),
    photoURL: clampString(params.photoURL, BLUEPRINT_LIMITS.MAX_PHOTO_URL_LEN, ""),
    color: sanitizeHexColor(params.color, "#00f0b5"),
    activeProjectId,
    settings: (sanitizeForFirestore(params.settings || {}) as Record<string, unknown>) || {},
    updatedAt: params.updatedAt
  };
  if (params.createdAt !== undefined) {
    doc.createdAt = params.createdAt;
  }
  return doc;
}

export function buildProjectDoc(params: {
  ownerId: string;
  project: Record<string, any>;
  createdAt?: unknown;
  updatedAt: unknown;
}): { projectId: string; data: Record<string, unknown> } {
  const ownerId = sanitizeId(params.ownerId, "usr");
  const project = params.project || {};
  const projectId = sanitizeId(project.id, "proj");
  const revRaw = Number(project.rev);
  const rev = Number.isFinite(revRaw) && revRaw >= 0 ? Math.floor(revRaw) : 1;

  // Separate top-level indexed metadata from module payload map
  const { id: _id, name: _n, type: _t, date: _d, location: _l, rev: _r, ...rest } = project;
  const payload = (sanitizeForFirestore(rest) as Record<string, unknown>) || {};

  const data: Record<string, unknown> = {
    id: projectId,
    ownerId,
    name: clampString(project.name, BLUEPRINT_LIMITS.MAX_PROJECT_NAME_LEN, "Projeto sem nome"),
    type: clampString(project.type, BLUEPRINT_LIMITS.MAX_PROJECT_TYPE_LEN, "Evento"),
    date: clampString(project.date, BLUEPRINT_LIMITS.MAX_PROJECT_DATE_LEN, ""),
    location: clampString(project.location, BLUEPRINT_LIMITS.MAX_PROJECT_LOCATION_LEN, ""),
    rev,
    payload,
    updatedAt: params.updatedAt
  };
  if (params.createdAt !== undefined) {
    data.createdAt = params.createdAt;
  }
  return { projectId, data };
}

export function hydrateProjectFromDoc(docData: Record<string, any>): Record<string, any> {
  const restoredPayload = (restoreFromFirestore(docData.payload || {}) as Record<string, any>) || {};
  return {
    ...restoredPayload,
    id: String(docData.id || ""),
    name: String(docData.name || "Projeto"),
    type: String(docData.type || "Evento"),
    date: String(docData.date || ""),
    location: String(docData.location || ""),
    rev: Number(docData.rev) || 1,
    ownerId: String(docData.ownerId || "")
  };
}

export function buildSharedProjectDoc(params: {
  ownerId: string;
  updatedBy: string;
  project: Record<string, any>;
  createdAt?: unknown;
  updatedAt: unknown;
}): { projectId: string; data: Record<string, unknown> } {
  const { projectId, data } = buildProjectDoc({
    ownerId: params.ownerId,
    project: params.project,
    createdAt: params.createdAt,
    updatedAt: params.updatedAt
  });
  // Strip local-only collaboration metadata flags from persisted payload
  if (data.payload && typeof data.payload === "object") {
    const p = data.payload as Record<string, unknown>;
    delete p._shared;
    delete p._sharedRole;
    delete p._sharedOwnerName;
    delete p.ownerId;
  }
  data.updatedBy = sanitizeId(params.updatedBy, "usr");
  return { projectId, data };
}

export function buildSharedMemberDoc(params: {
  uid: string;
  projectId: string;
  ownerId: string;
  role: "owner" | "editor" | "viewer";
  displayName?: string | null;
  email?: string | null;
  color?: string | null;
  inviteId?: string | null;
  joinedAt?: unknown;
  updatedAt: unknown;
}): Record<string, unknown> {
  const rawInvite = String(params.inviteId || "").trim();
  const inviteId = rawInvite && BLUEPRINT_LIMITS.ID_PATTERN.test(rawInvite)
    ? rawInvite.slice(0, BLUEPRINT_LIMITS.MAX_ID_LEN)
    : "";
  const doc: Record<string, unknown> = {
    uid: sanitizeId(params.uid, "usr"),
    projectId: sanitizeId(params.projectId, "proj"),
    ownerId: sanitizeId(params.ownerId, "usr"),
    role: params.role === "owner" || params.role === "viewer" ? params.role : "editor",
    displayName: clampString(params.displayName, BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LEN, "Produtor"),
    email: clampString(params.email, BLUEPRINT_LIMITS.MAX_EMAIL_LEN, "").toLowerCase(),
    color: sanitizeHexColor(params.color, "#00f0b5"),
    inviteId,
    updatedAt: params.updatedAt
  };
  if (params.joinedAt !== undefined) doc.joinedAt = params.joinedAt;
  return doc;
}

export function buildSharedRefDoc(params: {
  projectId: string;
  ownerId: string;
  projectName?: string | null;
  role: "owner" | "editor" | "viewer";
  inviteId?: string | null;
  joinedAt?: unknown;
  updatedAt: unknown;
}): Record<string, unknown> {
  const rawInvite = String(params.inviteId || "").trim();
  const inviteId = rawInvite && BLUEPRINT_LIMITS.ID_PATTERN.test(rawInvite)
    ? rawInvite.slice(0, BLUEPRINT_LIMITS.MAX_ID_LEN)
    : "";
  const doc: Record<string, unknown> = {
    projectId: sanitizeId(params.projectId, "proj"),
    ownerId: sanitizeId(params.ownerId, "usr"),
    projectName: clampString(params.projectName, BLUEPRINT_LIMITS.MAX_PROJECT_NAME_LEN, "Projeto compartilhado"),
    role: params.role === "owner" || params.role === "viewer" ? params.role : "editor",
    inviteId,
    updatedAt: params.updatedAt
  };
  if (params.joinedAt !== undefined) doc.joinedAt = params.joinedAt;
  return doc;
}

export function buildProjectInviteDoc(params: {
  inviteId: string;
  ownerId: string;
  ownerName?: string | null;
  ownerEmail?: string | null;
  inviteeEmail?: string | null;
  projectIds: string[];
  projectNames: string[];
  role: "editor" | "viewer";
  createdAt: unknown;
  updatedAt: unknown;
}): Record<string, unknown> {
  const ids = (params.projectIds || [])
    .slice(0, 20)
    .map((id) => sanitizeId(id, "proj"));
  const names = (params.projectNames || [])
    .slice(0, ids.length)
    .map((n) => clampString(n, BLUEPRINT_LIMITS.MAX_PROJECT_NAME_LEN, "Projeto"));
  while (names.length < ids.length) names.push("Projeto");

  return {
    id: sanitizeId(params.inviteId, "inv"),
    ownerId: sanitizeId(params.ownerId, "usr"),
    ownerName: clampString(params.ownerName, BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LEN, "Produtor"),
    ownerEmail: clampString(params.ownerEmail, BLUEPRINT_LIMITS.MAX_EMAIL_LEN, "").toLowerCase(),
    inviteeEmail: clampString(params.inviteeEmail, BLUEPRINT_LIMITS.MAX_EMAIL_LEN, "").toLowerCase(),
    projectIds: ids,
    projectNames: names,
    role: params.role === "viewer" ? "viewer" : "editor",
    status: "pending",
    acceptedBy: "",
    createdAt: params.createdAt,
    updatedAt: params.updatedAt
  };
}

export function buildPresenceDoc(params: {
  sessionId: string;
  uid: string;
  displayName?: string | null;
  color?: string | null;
  activeModule?: string | null;
  cursorX?: number;
  cursorY?: number;
  targetId?: string | null;
  selectionText?: string | null;
  windowState?: Record<string, unknown> | null;
  callHere?: Record<string, unknown> | null;
  lastPingMs?: number;
  updatedAt: unknown;
}): Record<string, unknown> {
  const clampCoord = (v: unknown) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return -1;
    return Math.max(-1, Math.min(2, Math.round(n * 10000) / 10000));
  };

  return {
    sessionId: sanitizeId(params.sessionId, "sess"),
    uid: sanitizeId(params.uid, "usr"),
    displayName: clampString(params.displayName, BLUEPRINT_LIMITS.MAX_DISPLAY_NAME_LEN, "Colab"),
    color: sanitizeHexColor(params.color, "#00f0b5"),
    activeModule: clampString(params.activeModule, 48, "overview"),
    cursorX: clampCoord(params.cursorX),
    cursorY: clampCoord(params.cursorY),
    targetId: clampString(params.targetId, 160, ""),
    selectionText: clampString(params.selectionText, 64, ""),
    windowState: params.windowState ? (sanitizeForFirestore(params.windowState) as Record<string, unknown>) : null,
    callHere: params.callHere ? (sanitizeForFirestore(params.callHere) as Record<string, unknown>) : null,
    lastPingMs: Number.isFinite(Number(params.lastPingMs)) && Number(params.lastPingMs) >= 0 ? Math.floor(Number(params.lastPingMs)) : Date.now(),
    updatedAt: params.updatedAt
  };
}

/**
 * Deterministic lightweight hash for diffing projects and settings so we skip no-op Firestore writes.
 */
export function stableHash(value: unknown): string {
  const json = JSON.stringify(value) || "";
  let h = 2166136261;
  for (let i = 0; i < json.length; i++) {
    h ^= json.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${json.length}:${(h >>> 0).toString(16)}`;
}
