/**
 * STAGE//OS — PWA Installability, Service Worker & Offline Connectivity Manager
 *
 * Handles:
 * - Service Worker registration (cache-first shell + network-first API)
 * - In-app PWA install prompt (beforeinstallprompt + iOS Safari instructions)
 * - Real-time online/offline detection + pending cloud sync count badge
 */

import { esc } from "./helpers.js";

class PwaManager {
  constructor() {
    this.deferredPrompt = null;
    this.isInstalled = false;
    this.isIOS = false;
    this.isOnline = typeof navigator !== "undefined" ? navigator.onLine !== false : true;
    this.pendingSyncCount = 0;
    this.swRegistered = false;
    this.listeners = new Set();
    this._ui = null;
    this._onReconnect = null;
  }

  init({ ui = null, onReconnect = null } = {}) {
    this._ui = ui;
    this._onReconnect = onReconnect;

    if (typeof window === "undefined") return;

    this.isInstalled =
      window.matchMedia?.("(display-mode: standalone)")?.matches ||
      window.navigator?.standalone === true;

    const ua = (window.navigator?.userAgent || "").toLowerCase();
    this.isIOS = /iphone|ipad|ipod/.test(ua);

    window.addEventListener("beforeinstallprompt", (ev) => {
      ev.preventDefault();
      this.deferredPrompt = ev;
      this.notify();
    });

    window.addEventListener("appinstalled", () => {
      this.isInstalled = true;
      this.deferredPrompt = null;
      this.notify();
      this._ui?.toast?.("STAGE//OS instalado como aplicativo!");
    });

    window.addEventListener("online", () => {
      this.isOnline = true;
      this.notify();
      this._ui?.toast?.("Conexão restabelecida — sincronizando alterações pendentes...");
      if (typeof this._onReconnect === "function") {
        void this._onReconnect();
      }
    });

    window.addEventListener("offline", () => {
      this.isOnline = false;
      this.notify();
      this._ui?.toast?.("Modo Offline ativo — suas edições continuam salvas localmente.");
    });

    this.registerServiceWorker();
    this.notify();
  }

  async registerServiceWorker() {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return false;
    if (window.electronAPI) return false; // Desktop Electron already runs offline locally
    try {
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      this.swRegistered = Boolean(reg);
      this.notify();
      return true;
    } catch (err) {
      console.warn("[PWA] Service worker registration skipped:", err?.message || err);
      return false;
    }
  }

  setPendingSyncCount(count) {
    const next = Math.max(0, Number(count) || 0);
    if (this.pendingSyncCount === next) return;
    this.pendingSyncCount = next;
    this.notify();
  }

  subscribe(fn) {
    if (typeof fn !== "function") return () => {};
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify() {
    this.renderConnectivityIndicator();
    this.renderInstallTrigger();
    for (const fn of this.listeners) {
      try { fn(this.getState()); } catch (_) {}
    }
  }

  getState() {
    return {
      isInstallable: Boolean(this.deferredPrompt),
      isInstalled: this.isInstalled,
      isIOS: this.isIOS,
      isOnline: this.isOnline,
      pendingSyncCount: this.pendingSyncCount,
      swRegistered: this.swRegistered
    };
  }

  async promptInstall() {
    if (this.isInstalled) {
      this._ui?.toast?.("O STAGE//OS já está instalado neste dispositivo.");
      return { ok: false, reason: "already-installed" };
    }
    if (this.deferredPrompt) {
      try {
        await this.deferredPrompt.prompt();
        const choice = await this.deferredPrompt.userChoice;
        if (choice?.outcome === "accepted") {
          this.isInstalled = true;
          this.deferredPrompt = null;
          this.notify();
          return { ok: true, outcome: "accepted" };
        }
        return { ok: false, outcome: choice?.outcome || "dismissed" };
      } catch (err) {
        return { ok: false, reason: err?.message || "Erro ao instalar." };
      }
    }
    if (this.isIOS && this._ui?.openModal) {
      this._ui.openModal("Instalar STAGE//OS no iPhone / iPad", `
        <p style="margin:0 0 12px;color:var(--muted);line-height:1.55;">
          Para usar o <strong>STAGE//OS</strong> em tela cheia e offline no iOS:
        </p>
        <ol style="margin:0 0 16px;padding-left:20px;line-height:1.65;font-size:13px;">
          <li>Toque no botão <strong>Compartilhar</strong> na barra do Safari.</li>
          <li>Role as opções e toque em <strong>Adicionar à Tela de Início</strong>.</li>
          <li>Confirme tocando em <strong>Adicionar</strong>.</li>
        </ol>
        <div style="display:flex;justify-content:flex-end;">
          <button type="button" class="btn btn-neon btn-sm" id="pwaIosOk">Entendi</button>
        </div>
      `, (body) => {
        body.querySelector("#pwaIosOk")?.addEventListener("click", () => this._ui.closeModal());
      });
      return { ok: true, iosGuide: true };
    }
    this._ui?.toast?.("Use o menu do navegador ('Instalar aplicativo') para instalar o STAGE//OS.");
    return { ok: false, reason: "prompt-unavailable" };
  }

  renderConnectivityIndicator() {
    const badge = document.getElementById("offlineStatusBadge");
    if (!badge) return;
    if (!this.isOnline) {
      badge.style.display = "inline-flex";
      badge.className = "offline-status-badge is-offline";
      const suffix = this.pendingSyncCount > 0 ? ` • ${this.pendingSyncCount} pendente(s)` : "";
      badge.innerHTML = `<span class="offline-dot"></span><span>Offline${esc(suffix)}</span>`;
      badge.title = "Sem conexão com a internet. Todas as alterações estão salvas localmente e serão sincronizadas ao reconectar.";
    } else if (this.pendingSyncCount > 0) {
      badge.style.display = "inline-flex";
      badge.className = "offline-status-badge is-syncing";
      badge.innerHTML = `<span class="offline-dot"></span><span>Sincronizando (${this.pendingSyncCount})</span>`;
      badge.title = "Enviando alterações locais pendentes para a nuvem.";
    } else {
      badge.style.display = "none";
      badge.innerHTML = "";
    }
  }

  renderInstallTrigger() {
    const btn = document.getElementById("btnPwaInstallTop");
    if (!btn) return;
    const canShow = !this.isInstalled && (Boolean(this.deferredPrompt) || this.isIOS);
    btn.style.display = canShow ? "flex" : "none";
  }
}

export const pwaManager = new PwaManager();
