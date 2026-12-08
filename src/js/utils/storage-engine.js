/**
 * STAGE//OS — Hybrid Storage Engine (IndexedDB + Safe Preferences + Undo Budget)
 *
 * Provides:
 * 1. Asynchronous IndexedDB persistence for full workspaces (hundreds of MB),
 *    automatic/manual versioned snapshots, and persistent offline sync queue.
 * 2. Safe localStorage preferences wrapper with QuotaExceededError handling.
 * 3. Byte-size and Firestore 1 MiB payload estimator.
 * 4. Memory-bounded Undo/Redo stack per project.
 */

export const FIRESTORE_DOC_LIMIT_BYTES = 1048576; // 1 MiB hard Firestore limit
export const FIRESTORE_WARN_THRESHOLD = 0.75; // Warn at 75% (~768 KiB)
export const LOCALSTORAGE_SAFE_LIMIT_BYTES = 3.5 * 1024 * 1024; // Leave headroom under 5 MB cap

const IDB_NAME = "stageos_db_v1";
const IDB_VERSION = 1;
const STORE_WORKSPACES = "workspaces";
const STORE_SNAPSHOTS = "snapshots";
const STORE_SYNC_QUEUE = "syncQueue";

export function estimateJsonBytes(value) {
  try {
    const str = typeof value === "string" ? value : JSON.stringify(value);
    if (!str) return 0;
    if (typeof TextEncoder !== "undefined") {
      return new TextEncoder().encode(str).length;
    }
    return Buffer.byteLength(str, "utf8");
  } catch (_) {
    return 0;
  }
}

export function formatBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function assessFirestorePayloadSize(project) {
  const bytes = estimateJsonBytes(project);
  const ratio = bytes / FIRESTORE_DOC_LIMIT_BYTES;
  let status = "ok";
  if (bytes >= FIRESTORE_DOC_LIMIT_BYTES * 0.95) status = "critical";
  else if (ratio >= FIRESTORE_WARN_THRESHOLD) status = "warning";
  return {
    bytes,
    limitBytes: FIRESTORE_DOC_LIMIT_BYTES,
    percent: Math.min(100, Math.round(ratio * 100)),
    ratio,
    status,
    formatted: formatBytes(bytes)
  };
}

export function isQuotaError(err) {
  if (!err) return false;
  return (
    err.name === "QuotaExceededError" ||
    err.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    err.code === 22 ||
    err.code === 1014 ||
    /quota/i.test(String(err.message || ""))
  );
}

// ==================== SAFE LOCAL PREFERENCES ====================

export function getPref(key, fallback = null) {
  try {
    if (typeof localStorage === "undefined") return fallback;
    const val = localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch (_) {
    return fallback;
  }
}

export function setPref(key, value) {
  try {
    if (typeof localStorage === "undefined") return { ok: false, reason: "unavailable" };
    localStorage.setItem(key, String(value));
    return { ok: true };
  } catch (err) {
    return { ok: false, quotaExceeded: isQuotaError(err), error: err };
  }
}

export function removePref(key) {
  try {
    if (typeof localStorage === "undefined") return false;
    localStorage.removeItem(key);
    return true;
  } catch (_) {
    return false;
  }
}

// ==================== MEMORY-BOUNDED UNDO / REDO ====================

export class UndoHistory {
  constructor({ maxEntries = 30, maxBytesPerProject = 8 * 1024 * 1024 } = {}) {
    this.maxEntries = maxEntries;
    this.maxBytesPerProject = maxBytesPerProject;
    this._undo = new Map();
    this._redo = new Map();
  }

  push(projectId, label, snapshot) {
    if (!projectId || !snapshot) return false;
    const cloned = structuredClone(snapshot);
    const bytes = estimateJsonBytes(cloned);
    const stack = this._undo.get(projectId) || [];
    stack.push({
      label: String(label || "Alteração"),
      snapshot: cloned,
      bytes,
      at: Date.now()
    });

    while (stack.length > this.maxEntries) {
      stack.shift();
    }
    let totalBytes = stack.reduce((acc, item) => acc + (item.bytes || 0), 0);
    while (stack.length > 1 && totalBytes > this.maxBytesPerProject) {
      const removed = stack.shift();
      totalBytes -= removed?.bytes || 0;
    }

    this._undo.set(projectId, stack);
    this._redo.set(projectId, []);
    return true;
  }

  canUndo(projectId) {
    return Boolean(projectId && (this._undo.get(projectId)?.length || 0) > 0);
  }

  canRedo(projectId) {
    return Boolean(projectId && (this._redo.get(projectId)?.length || 0) > 0);
  }

  undo(projectId, currentProject) {
    const uStack = this._undo.get(projectId);
    if (!uStack || !uStack.length) return { ok: false };
    const entry = uStack.pop();
    const rStack = this._redo.get(projectId) || [];
    const curClone = structuredClone(currentProject);
    rStack.push({
      label: entry.label,
      snapshot: curClone,
      bytes: estimateJsonBytes(curClone),
      at: Date.now()
    });
    while (rStack.length > this.maxEntries) rStack.shift();
    this._redo.set(projectId, rStack);
    return { ok: true, label: entry.label, snapshot: entry.snapshot };
  }

  redo(projectId, currentProject) {
    const rStack = this._redo.get(projectId);
    if (!rStack || !rStack.length) return { ok: false };
    const entry = rStack.pop();
    const uStack = this._undo.get(projectId) || [];
    const curClone = structuredClone(currentProject);
    uStack.push({
      label: entry.label,
      snapshot: curClone,
      bytes: estimateJsonBytes(curClone),
      at: Date.now()
    });
    while (uStack.length > this.maxEntries) uStack.shift();
    this._undo.set(projectId, uStack);
    return { ok: true, label: entry.label, snapshot: entry.snapshot };
  }

  clear(projectId = null) {
    if (projectId) {
      this._undo.delete(projectId);
      this._redo.delete(projectId);
    } else {
      this._undo.clear();
      this._redo.clear();
    }
  }

  getStats(projectId) {
    const uStack = this._undo.get(projectId) || [];
    const rStack = this._redo.get(projectId) || [];
    const bytes = uStack.reduce((a, b) => a + (b.bytes || 0), 0)
      + rStack.reduce((a, b) => a + (b.bytes || 0), 0);
    return { undoCount: uStack.length, redoCount: rStack.length, bytes };
  }
}

// ==================== SNAPSHOT VALIDATION ====================

export function validateBackupPayload(raw) {
  const errors = [];
  const warnings = [];
  if (!raw || typeof raw !== "object") {
    return { valid: false, errors: ["O arquivo não contém um objeto JSON válido."], warnings, summary: null };
  }

  // Support both full workspace backup ({ projects: [...] }) and single-project backup ({ id, name, tasks, ... })
  let projects = [];
  let mode = "workspace";
  if (Array.isArray(raw.projects)) {
    projects = raw.projects;
    mode = "workspace";
  } else if (raw.project && typeof raw.project === "object" && raw.project.id) {
    projects = [raw.project];
    mode = "single-project";
  } else if (raw.id && (Array.isArray(raw.tasks) || raw.finance || Array.isArray(raw.crm))) {
    projects = [raw];
    mode = "single-project";
  } else {
    errors.push("Estrutura incompatível: não foram encontrados projetos válidos no backup.");
  }

  const validProjects = [];
  let totalTasks = 0;
  let totalLedger = 0;
  let totalCrm = 0;
  let totalCalendar = 0;
  let totalNotes = 0;

  projects.forEach((p, idx) => {
    if (!p || typeof p !== "object") {
      errors.push(`Projeto #${idx + 1} está corrompido ou vazio.`);
      return;
    }
    const name = String(p.name || "").trim();
    if (!name) {
      warnings.push(`Projeto #${idx + 1} sem nome (será restaurado como "Projeto Restaurado").`);
    }
    validProjects.push(p);
    totalTasks += Array.isArray(p.tasks) ? p.tasks.length : 0;
    totalLedger += Array.isArray(p.finance?.ledger) ? p.finance.ledger.length : 0;
    totalCrm += Array.isArray(p.crm) ? p.crm.length : 0;
    totalCalendar += Array.isArray(p.calendar) ? p.calendar.length : 0;
    totalNotes += Array.isArray(p.notes) ? p.notes.length : 0;
  });

  if (projects.length > 0 && validProjects.length === 0) {
    errors.push("Nenhum projeto válido pôde ser lido deste arquivo.");
  }

  return {
    valid: errors.length === 0,
    mode,
    errors,
    warnings,
    summary: {
      projectCount: validProjects.length,
      projectNames: validProjects.map((p, i) => String(p.name || `Projeto ${i + 1}`)),
      totalTasks,
      totalLedger,
      totalCrm,
      totalCalendar,
      totalNotes,
      bytes: estimateJsonBytes(raw)
    },
    projects: validProjects
  };
}

// ==================== INDEXEDDB ENGINE ====================

let _dbPromise = null;

function isIndexedDbSupported() {
  return typeof indexedDB !== "undefined" && indexedDB !== null;
}

export function openStageDb() {
  if (!isIndexedDbSupported()) return Promise.resolve(null);
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = (ev) => {
        const db = ev.target.result;
        if (!db.objectStoreNames.contains(STORE_WORKSPACES)) {
          db.createObjectStore(STORE_WORKSPACES, { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
          const snapStore = db.createObjectStore(STORE_SNAPSHOTS, { keyPath: "id" });
          snapStore.createIndex("byProject", "projectId", { unique: false });
          snapStore.createIndex("byCreatedAt", "createdAt", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_SYNC_QUEUE)) {
          const qStore = db.createObjectStore(STORE_SYNC_QUEUE, { keyPath: "id" });
          qStore.createIndex("byCreatedAt", "createdAt", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        _dbPromise = null;
        resolve(null);
      };
    } catch (_) {
      _dbPromise = null;
      resolve(null);
    }
  });
  return _dbPromise;
}

async function idbTx(storeName, mode, runner) {
  const db = await openStageDb();
  if (!db) return null;
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, mode);
      const os = tx.objectStore(storeName);
      const req = runner(os);
      if (req && typeof req === "object" && "onsuccess" in req) {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      } else {
        tx.oncomplete = () => resolve(req ?? true);
        tx.onerror = () => reject(tx.error);
      }
    } catch (err) {
      reject(err);
    }
  });
}

export const hybridStorage = {
  isSupported: isIndexedDbSupported,

  async saveWorkspace(key, state) {
    if (!key || !state) return { ok: false };
    try {
      const record = {
        key,
        updatedAt: Date.now(),
        bytes: estimateJsonBytes(state),
        state
      };
      await idbTx(STORE_WORKSPACES, "readwrite", (os) => os.put(record));
      return { ok: true, bytes: record.bytes, updatedAt: record.updatedAt };
    } catch (err) {
      return { ok: false, error: err };
    }
  },

  async loadWorkspace(key) {
    if (!key) return null;
    try {
      const rec = await idbTx(STORE_WORKSPACES, "readonly", (os) => os.get(key));
      return rec || null;
    } catch (_) {
      return null;
    }
  },

  async saveSnapshot({ projectId = "workspace", projectName = "Workspace", label = "Snapshot automático", kind = "auto", data, maxAutoPerProject = 15 } = {}) {
    if (!data) return null;
    const cloned = structuredClone(data);
    const entry = {
      id: `snap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      projectId: String(projectId || "workspace"),
      projectName: String(projectName || "Workspace"),
      label: String(label || "Snapshot"),
      kind: kind === "manual" ? "manual" : "auto",
      createdAt: Date.now(),
      bytes: estimateJsonBytes(cloned),
      data: cloned
    };
    try {
      await idbTx(STORE_SNAPSHOTS, "readwrite", (os) => os.put(entry));
      if (entry.kind === "auto") {
        await this.pruneAutoSnapshots(entry.projectId, maxAutoPerProject);
      }
      return entry;
    } catch (_) {
      return null;
    }
  },

  async listSnapshots(projectId = null) {
    try {
      const all = await idbTx(STORE_SNAPSHOTS, "readonly", (os) => os.getAll());
      const rows = Array.isArray(all) ? all : [];
      const filtered = projectId ? rows.filter((r) => r.projectId === projectId) : rows;
      return filtered
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .map(({ data: _omit, ...meta }) => meta);
    } catch (_) {
      return [];
    }
  },

  async getSnapshot(snapshotId) {
    if (!snapshotId) return null;
    try {
      return await idbTx(STORE_SNAPSHOTS, "readonly", (os) => os.get(snapshotId));
    } catch (_) {
      return null;
    }
  },

  async deleteSnapshot(snapshotId) {
    if (!snapshotId) return false;
    try {
      await idbTx(STORE_SNAPSHOTS, "readwrite", (os) => os.delete(snapshotId));
      return true;
    } catch (_) {
      return false;
    }
  },

  async pruneAutoSnapshots(projectId, keepCount = 15) {
    try {
      const all = await idbTx(STORE_SNAPSHOTS, "readonly", (os) => os.getAll());
      const autos = (Array.isArray(all) ? all : [])
        .filter((s) => s.kind === "auto" && (!projectId || s.projectId === projectId))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      const excess = autos.slice(keepCount);
      for (const old of excess) {
        await this.deleteSnapshot(old.id);
      }
    } catch (_) {}
  },

  // Persistent Offline Sync Queue
  async enqueueSync(item) {
    if (!item || !item.projectId) return null;
    const entry = {
      id: `sq_${item.projectId}`,
      projectId: String(item.projectId),
      reason: String(item.reason || "local-edit"),
      rev: Number(item.rev) || 0,
      createdAt: Date.now(),
      attempts: Number(item.attempts) || 0
    };
    try {
      await idbTx(STORE_SYNC_QUEUE, "readwrite", (os) => os.put(entry));
      return entry;
    } catch (_) {
      return null;
    }
  },

  async listSyncQueue() {
    try {
      const all = await idbTx(STORE_SYNC_QUEUE, "readonly", (os) => os.getAll());
      return (Array.isArray(all) ? all : []).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    } catch (_) {
      return [];
    }
  },

  async removeSyncQueueItem(projectId) {
    if (!projectId) return false;
    try {
      await idbTx(STORE_SYNC_QUEUE, "readwrite", (os) => os.delete(`sq_${projectId}`));
      return true;
    } catch (_) {
      return false;
    }
  },

  async clearSyncQueue() {
    try {
      await idbTx(STORE_SYNC_QUEUE, "readwrite", (os) => os.clear());
      return true;
    } catch (_) {
      return false;
    }
  }
};
