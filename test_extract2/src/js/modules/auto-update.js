/**
 * Auto-Update Manager (Renderer-side)
 * STRICT RULE: Never download or install automatically.
 * Flow: Check -> Notify (toast + notification bell) -> Versions tab with Release Notes
 *       -> User chooses Download -> Downloaded notification + modal:
 *          [Reiniciar e atualizar] | [Atualizar ao reiniciar] | [Cancelar]
 */
import { esc } from "../utils/helpers.js";
import { notifyUpdate } from "./notifications.js";

function compareSemver(a, b) {
  const pa = String(a || "0.0.0").replace(/^v/i, "").split(".").map(n => parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0").replace(/^v/i, "").split(".").map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

export function createAutoUpdateManager({ store, ui, electronAPI, getAppInfo, onStateChange }) {
  let isChecking = false;
  let lastState = {
    state: "idle",
    version: null,
    releaseNotes: "",
    percent: 0,
    message: "Pronto para verificar atualizações no GitHub."
  };

  function updateState(next) {
    lastState = { ...lastState, ...next, timestamp: Date.now() };
    if (typeof onStateChange === "function") onStateChange(lastState);
    window.dispatchEvent(new CustomEvent("updater:status", { detail: lastState }));
  }

  function openVersionsSection() {
    window.dispatchEvent(new CustomEvent("navigate:settings", { detail: { tab: "versoes" } }));
  }

  function openDownloadedConfirmation(version) {
    ui.openModal("Atualização Baixada", `
      <p style="margin:0 0 8px;color:var(--text);">
        A versão <strong class="mono c-cyan">v${esc(version || lastState.version || "")}</strong> foi baixada e está pronta para instalar.
      </p>
      <p style="margin:0 0 14px;color:var(--muted);font-size:12.5px;">
        O STAGE//OS nunca instala atualizações sem sua confirmação. Escolha como deseja prosseguir:
      </p>
      <div style="display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;">
        <button type="button" class="btn btn-ghost" id="updCancel">Cancelar</button>
        <button type="button" class="btn" id="updOnRestart">Atualizar ao reiniciar</button>
        <button type="button" class="btn btn-neon" id="updNow">⚡ Reiniciar e atualizar</button>
      </div>
    `, (body) => {
      body.querySelector("#updCancel").onclick = async () => {
        if (electronAPI?.setInstallOnQuit) await electronAPI.setInstallOnQuit(false);
        ui.closeModal();
        ui.toast("Instalação cancelada.");
      };
      body.querySelector("#updOnRestart").onclick = async () => {
        if (electronAPI?.setInstallOnQuit) await electronAPI.setInstallOnQuit(true);
        ui.closeModal();
        ui.toast("A atualização será aplicada quando você fechar e abrir o app.");
      };
      body.querySelector("#updNow").onclick = async () => {
        ui.closeModal();
        await installUpdate();
      };
    });
  }

  function handleStatusEvent(data) {
    if (!data || !data.state) return;
    updateState(data);

    if (data.state === "available" && data.version) {
      notifyUpdate(
        `Nova versão v${data.version} disponível`,
        "Clique na seta para ver as novidades e escolher se deseja baixar."
      );
      ui.toastClickable(
        `Nova versão v${data.version} disponível!`,
        openVersionsSection,
        "Ver versões"
      );
    } else if (data.state === "downloaded") {
      notifyUpdate(
        `Versão v${data.version || ""} pronta para instalar`,
        "Download concluído. Clique para escolher reiniciar agora ou depois."
      );
      ui.toastClickable(
        `Versão v${data.version || ""} baixada!`,
        () => openDownloadedConfirmation(data.version),
        "Instalar"
      );
      openDownloadedConfirmation(data.version);
    }
  }

  // Subscribe once to Electron IPC updater events
  if (electronAPI?.onUpdaterStatus) {
    electronAPI.onUpdaterStatus(handleStatusEvent);
  }

  async function checkGitHubLatestFallback(silent) {
    const owner = store.state.settings.githubOwner || "DyFuchs";
    const repo = store.state.settings.githubRepo || "stageOS";
    const currentVer = getAppInfo?.()?.version || "1.2.7";

    try {
      const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`, {
        headers: { Accept: "application/vnd.github.v3+json" }
      });
      if (!res.ok) {
        if (!silent) {
          const msg = res.status === 404
            ? `Nenhuma release publicada ainda em ${owner}/${repo}.`
            : `GitHub retornou HTTP ${res.status}.`;
          updateState({ state: "up-to-date", message: msg });
          ui.toast(msg);
        }
        return { ok: false, message: `HTTP ${res.status}` };
      }
      const latest = await res.json();
      const latestVer = String(latest.tag_name || "").replace(/^v/i, "");
      if (latestVer && compareSemver(latestVer, currentVer) > 0) {
        handleStatusEvent({
          state: "available",
          version: latestVer,
          releaseNotes: latest.body || "",
          releaseDate: latest.published_at || "",
          message: `Nova versão v${latestVer} encontrada em ${owner}/${repo}!`
        });
        return { ok: true, available: true, version: latestVer, releaseNotes: latest.body || "" };
      } else {
        const msg = `Você já está na versão mais recente (v${currentVer}).`;
        updateState({ state: "up-to-date", version: currentVer, message: msg });
        if (!silent) ui.toast(msg);
        return { ok: true, available: false, version: currentVer };
      }
    } catch (err) {
      const msg = `Erro ao consultar GitHub: ${err?.message || "sem conexão"}`;
      updateState({ state: "error", message: msg });
      if (!silent) ui.toast(msg);
      return { ok: false, message: msg };
    }
  }

  async function checkForUpdates(silent = false) {
    if (isChecking) return { ok: false, message: "Verificação já em andamento." };
    isChecking = true;
    if (!silent) updateState({ state: "checking", message: "Verificando atualizações no GitHub..." });

    try {
      const info = getAppInfo?.() || {};
      if (electronAPI?.checkUpdates && info.isPackaged) {
        const result = await electronAPI.checkUpdates();
        if (!result.ok && !silent) {
          updateState({ state: "error", message: result.message || "Erro ao verificar atualizações." });
          ui.toast(result.message || "Erro ao verificar atualizações.");
        }
        return result;
      }
      return await checkGitHubLatestFallback(silent);
    } finally {
      isChecking = false;
    }
  }

  async function downloadUpdate() {
    const info = getAppInfo?.() || {};
    if (!electronAPI?.downloadUpdate || !info.isPackaged) {
      ui.toast("No modo desenvolvimento, baixe os instaladores diretamente pela aba Versões.");
      openVersionsSection();
      return { ok: false, message: "Requer app empacotado." };
    }
    updateState({ state: "downloading", percent: 0, message: "Iniciando download da atualização..." });
    return electronAPI.downloadUpdate();
  }

  async function installUpdate() {
    if (!electronAPI?.installUpdate) {
      ui.toast("Instalação automática disponível apenas na versão instalada.");
      return { ok: false };
    }
    updateState({ state: "installing", message: "Reiniciando para instalar atualização..." });
    return electronAPI.installUpdate();
  }

  function setupAutoCheckOnStart() {
    if (!store.state.settings.autoUpdate) return;
    setTimeout(() => checkForUpdates(true), 2500);
  }

  return {
    checkForUpdates,
    downloadUpdate,
    installUpdate,
    openDownloadedConfirmation,
    setupAutoCheckOnStart,
    getState: () => lastState,
    get isChecking() { return isChecking; }
  };
}
