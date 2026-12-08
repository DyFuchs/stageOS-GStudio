/**
 * STAGE//OS — Error Boundary & Diagnostics Buffer
 *
 * Isolates rendering exceptions inside individual modules so a single bad field
 * never freezes navigation or traps user data. Captures global errors in a
 * bounded in-memory ring buffer accessible on demand in Settings.
 */

import { esc } from "./helpers.js";

const MAX_LOG_ENTRIES = 50;

export class ErrorLogBuffer {
  constructor(limit = MAX_LOG_ENTRIES) {
    this.limit = limit;
    this._entries = [];
  }

  record(source, err, extra = {}) {
    const message = err instanceof Error ? err.message : String(err || "Erro desconhecido");
    const stack = err instanceof Error && err.stack ? String(err.stack).slice(0, 1600) : "";
    const entry = {
      id: `err_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      at: new Date().toISOString(),
      source: String(source || "runtime"),
      message,
      stack,
      ...extra
    };
    this._entries.unshift(entry);
    if (this._entries.length > this.limit) {
      this._entries.length = this.limit;
    }
    return entry;
  }

  list() {
    return [...this._entries];
  }

  clear() {
    this._entries = [];
  }

  toReportJson(meta = {}) {
    return JSON.stringify({
      app: "STAGE//OS",
      exportedAt: new Date().toISOString(),
      meta,
      errors: this._entries
    }, null, 2);
  }
}

export const errorLog = new ErrorLogBuffer();

let _globalInstalled = false;

export function installGlobalErrorHandlers({ onError = null } = {}) {
  if (_globalInstalled || typeof window === "undefined") return;
  _globalInstalled = true;

  window.addEventListener("error", (ev) => {
    const err = ev.error || new Error(ev.message || "Erro inesperado na interface");
    const entry = errorLog.record("window.error", err, {
      filename: ev.filename || "",
      lineno: ev.lineno || 0
    });
    if (typeof onError === "function") {
      try { onError(entry); } catch (_) {}
    }
  });

  window.addEventListener("unhandledrejection", (ev) => {
    const reason = ev.reason instanceof Error ? ev.reason : new Error(String(ev.reason || "Promessa rejeitada"));
    const entry = errorLog.record("unhandledrejection", reason);
    if (typeof onError === "function") {
      try { onError(entry); } catch (_) {}
    }
  });
}

/**
 * Runs a module render function inside an isolated error boundary.
 * If renderFn throws, renders a clean, accessible recovery panel inside `root`
 * with Retry, Undo, and Emergency JSON Backup controls.
 */
export function runInModuleBoundary(root, moduleId, renderFn, {
  moduleLabel = moduleId,
  onRetry = null,
  onUndo = null,
  canUndo = false,
  onEmergencyBackup = null
} = {}) {
  if (!root || typeof renderFn !== "function") return { ok: false };
  try {
    renderFn();
    return { ok: true };
  } catch (err) {
    console.error(`[STAGE//OS ErrorBoundary:${moduleId}]`, err);
    const entry = errorLog.record(`module:${moduleId}`, err);

    root.innerHTML = `
      <section class="card error-boundary-card" role="alert" aria-live="assertive" style="max-width:680px;margin:24px auto;padding:24px;border:1px solid rgba(220,38,38,0.45);background:rgba(15,23,42,0.88);">
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;">
          <div style="width:40px;height:40px;border-radius:10px;display:grid;place-items:center;background:rgba(220,38,38,0.16);color:#f87171;font-weight:800;font-size:18px;">!</div>
          <div>
            <h2 style="margin:0;font-size:16px;color:var(--text);">Falha isolada no módulo ${esc(moduleLabel)}</h2>
            <p style="margin:2px 0 0;font-size:12.5px;color:var(--muted);">Seus dados permanecem protegidos e as demais abas continuam funcionando normalmente.</p>
          </div>
        </div>
        <div style="padding:10px 12px;border-radius:8px;background:rgba(0,0,0,0.28);border:1px solid var(--border);font-family:var(--font-mono, monospace);font-size:12px;color:#fca5a5;margin-bottom:16px;word-break:break-word;">
          ${esc(entry.message)}
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          <button type="button" class="btn btn-neon btn-sm" id="ebRetryBtn">Recarregar aba</button>
          ${canUndo ? `<button type="button" class="btn btn-ghost btn-sm" id="ebUndoBtn">Desfazer última alteração</button>` : ""}
          <button type="button" class="btn btn-ghost btn-sm" id="ebBackupBtn">Baixar backup emergencial (JSON)</button>
        </div>
      </section>
    `;

    const retryBtn = root.querySelector("#ebRetryBtn");
    if (retryBtn && typeof onRetry === "function") {
      retryBtn.onclick = () => onRetry();
    }
    const undoBtn = root.querySelector("#ebUndoBtn");
    if (undoBtn && typeof onUndo === "function") {
      undoBtn.onclick = () => onUndo();
    }
    const backupBtn = root.querySelector("#ebBackupBtn");
    if (backupBtn && typeof onEmergencyBackup === "function") {
      backupBtn.onclick = () => onEmergencyBackup();
    }

    return { ok: false, error: entry };
  }
}
