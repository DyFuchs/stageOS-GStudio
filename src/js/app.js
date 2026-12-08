import { store, DEFAULT_SHORTCUTS } from "./store.js";
import { esc, fmtBRL, downloadJsonFile } from "./utils/helpers.js";
import { svgIcon, hasIcon } from "./utils/icons.js";
import { MODULE_CATALOG, PROJECT_TEMPLATES, COLOR_PRESETS, createProjectFromTemplate } from "./templates.js";
import { collab } from "./collab.js";
import { registerWindowOpener } from "./utils/window-manager.js";
import { initMentionsEngine } from "./mentions.js";
import { renderOverview } from "./modules/overview.js";
import { renderTeam, handleIncomingTeamEvent } from "./modules/team.js";
import { renderTasks, openTaskModal, applyRemoteCoedit, setTasksOwnerFilter } from "./modules/tasks.js";
import { renderTags, openNewTagModal } from "./modules/tags.js";
import { renderAiChat, executeAgentAction, handleIncomingAiEvent, openDirectMessageWith } from "./modules/ai-chat.js";
import { renderFinance, openNewFinanceModal } from "./modules/finance.js";
import { renderCrm, openCrmModal, setCrmSearchFilter } from "./modules/crm.js";
import { renderCalendar, openNewCalEventModal } from "./modules/calendar.js";
import { renderNotes, createNewNote, setActiveNoteId } from "./modules/notes.js";
import { renderFiles, openNewFileModal } from "./modules/files.js";
import { renderRichTemplates, openRichTemplateEditor } from "./modules/rich-templates.js";
import { renderSettings, setSettingsActiveTab } from "./modules/settings.js";
import { createAutoUpdateManager } from "./modules/auto-update.js";
import { initNotifications, notifyTask, notifyInfo, notifyCall } from "./modules/notifications.js";
import { parseJoinLink, buildJoinLink, saveRoomFromLink, getSavedRooms, normalizeWsUrl } from "./rooms.js";
import { openAccountModal, ensureAccount, hasAccount, identityLabel } from "./accounts.js";
import { fetchSession, openBrowserLogin } from "./auth-client.js";
import { initContextMenu } from "./context-menu.js";
import { initMobileShell } from "./mobile-shell.js";
import { cloudSync } from "./cloud-sync.js";
import { installGlobalErrorHandlers, runInModuleBoundary, errorLog } from "./utils/error-boundary.js";
import { moduleLifecycle, modalLifecycle } from "./utils/lifecycle.js";
import { pwaManager } from "./utils/pwa-manager.js";

let appInfo = {
  version: "1.2.7",
  platform: "web",
  isPackaged: false,
  serverRunning: false,
  serverPort: 8787,
  hostRoom: "",
  hasPassword: false,
  hostToken: "",
  participantToken: "",
  agentApiUrl: "http://127.0.0.1:4789",
  localIPs: []
};
let updaterState = { state: "idle", message: "Pronto para verificar atualizações no GitHub." };

function setBootProgress(pct, msg) {
  const fill = document.getElementById("bootFill");
  const st = document.getElementById("bootStatus");
  if (fill) fill.style.width = `${pct}%`;
  if (st && msg) st.textContent = msg;
}

function finishBootSplash() {
  setBootProgress(100, "Pronto!");
  const sp = document.getElementById("bootSplash");
  if (!sp) return;
  setTimeout(() => {
    sp.classList.add("done");
    setTimeout(() => sp.remove(), 450);
  }, 240);
}

export const ui = {
  toast(msg) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.onclick = null;
    el.classList.remove("clickable", "persistent");
    el.textContent = String(msg ?? "");
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 2800);
  },
  toastClickable(msg, onClick, actionLabel = "Abrir") {
    const el = document.getElementById("toast");
    if (!el) return;
    clearTimeout(el._t);
    el.classList.remove("show");
    el.classList.add("clickable", "persistent");
    el.innerHTML = `<span>${esc(msg)}</span><span class="toast-action">${esc(actionLabel)}</span><button type="button" class="toast-dismiss" aria-label="Fechar">✕</button>`;
    void el.offsetWidth;
    el.classList.add("show");
    const dismiss = el.querySelector(".toast-dismiss");
    if (dismiss) {
      dismiss.onclick = (e) => {
        e.stopPropagation();
        el.classList.remove("show", "clickable", "persistent");
        el.onclick = null;
      };
    }
    el.onclick = () => {
      el.classList.remove("show", "clickable", "persistent");
      el.onclick = null;
      if (typeof onClick === "function") onClick();
    };
  },
  toastUndo(msg) {
    ui.toastClickable(msg, () => {
      const res = store.undo?.();
      if (res?.ok) ui.toast(`Desfeito: ${res.label || "última ação"}`);
      else ui.toast("Nada para desfazer.");
    }, "Desfazer");
    const el = document.getElementById("toast");
    if (el) {
      clearTimeout(el._t);
      el._t = setTimeout(() => {
        el.classList.remove("show", "clickable", "persistent");
        el.onclick = null;
      }, 6000);
    }
  },
  async exportReportPdf(title, htmlContent) {
    const safeName = String(title || "Relatorio_STAGEOS").replace(/[^\w\d-]+/g, "_") + ".pdf";
    const fullHtml = `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="UTF-8"><title>${esc(title || "Relatório STAGE//OS")}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; background: #fff; margin: 28px; font-size: 13px; line-height: 1.5; }
  h1 { font-size: 20px; margin: 0 0 6px; color: #0f172a; border-bottom: 2px solid #00a884; padding-bottom: 6px; }
  h2 { font-size: 14px; margin: 18px 0 8px; color: #1e293b; text-transform: uppercase; letter-spacing: 0.5px; }
  .meta { color: #475569; font-size: 11.5px; margin: 0 0 16px; }
  .kpi-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 16px; }
  .kpi-box { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px; }
  .kpi-box .lbl { font-size: 10px; text-transform: uppercase; color: #64748b; }
  .kpi-box .val { font-size: 16px; font-weight: 700; margin-top: 3px; }
  .pos { color: #15803d; } .neg { color: #dc2626; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 12px; font-size: 12px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
  th { background: #f1f5f9; font-size: 11px; text-transform: uppercase; }
</style></head><body>${htmlContent}</body></html>`;
    if (window.electronAPI?.exportPdf) {
      try {
        const res = await window.electronAPI.exportPdf(fullHtml, safeName);
        if (res?.ok) ui.toast(`PDF exportado com sucesso!`);
        else if (!res?.canceled) ui.toast(res?.error || "Não foi possível exportar o PDF.");
        return;
      } catch (err) {
        ui.toast(`Erro ao gerar PDF: ${err?.message || err}`);
        return;
      }
    }
    // Web fallback: open clean print window or window.print()
    try {
      const w = window.open("", "_blank", "width=920,height=700");
      if (w) {
        w.document.open();
        w.document.write(fullHtml);
        w.document.close();
        setTimeout(() => { w.focus(); w.print(); }, 200);
        return;
      }
    } catch (_) {}
    window.print();
  },
  openCommandPalette() { openCommandPaletteModal(); },
  openQuickAddModal() { openQuickAddModalDialog(); },
  openPhasesManagerModal() { openPhasesManagerDialog(); },
  openTrashModal() { openTrashModalDialog(); },
  openShortcutsModal() { openShortcutsModalDialog(); },
  toggleZenMode() {
    const shell = document.getElementById("appShell");
    if (!shell) return;
    const on = shell.classList.toggle("zen-mode");
    ui.toast(on ? "Modo Zen ativado (Alt+Z para sair)" : "Modo Zen desativado");
  },
  playChime(kind = "soft") {
    if (store.state.settings?.soundEnabled === false) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(kind === "alert" ? 880 : 660, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(kind === "alert" ? 1174 : 990, ctx.currentTime + 0.09);
      gain.gain.setValueAtTime(0.001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.055, ctx.currentTime + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.17);
      setTimeout(() => { try { ctx.close(); } catch (_) {} }, 240);
    } catch (_) {}
  },
  openModal(title, html, onMount) {
    modalLifecycle.dispose();
    document.getElementById("modalTitle").textContent = title;
    const body = document.getElementById("modalBody");
    body.innerHTML = html;
    document.getElementById("modalBackdrop").classList.add("open");
    if (onMount) onMount(body, modalLifecycle);
    if (!document.documentElement.classList.contains("stage-mobile")) {
      const firstInput = body.querySelector("input, textarea, select");
      if (firstInput) setTimeout(() => firstInput.focus(), 30);
    }
  },
  closeModal() {
    modalLifecycle.dispose();
    document.getElementById("modalBackdrop").classList.remove("open");
  },
  lifecycle: moduleLifecycle,
  modalLifecycle,
  errorLog,
  pwa: pwaManager,
  promptModal(title, label, placeholder, onSubmit) {
    ui.openModal(title, `
      <div class="field"><label>${esc(label)}</label><input type="text" id="pmVal" placeholder="${esc(placeholder)}"></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px;">
        <button class="btn btn-ghost" id="pmCancel">Cancelar</button>
        <button class="btn btn-neon" id="pmOk">Confirmar</button>
      </div>
    `, (body) => {
      const inp = body.querySelector("#pmVal");
      const submit = () => { const v = inp.value.trim(); if (!v) return; ui.closeModal(); onSubmit(v); };
      body.querySelector("#pmCancel").onclick = () => ui.closeModal();
      body.querySelector("#pmOk").onclick = submit;
      inp.onkeydown = (e) => { if (e.key === "Enter") submit(); };
    });
  },
  confirmModal(title, message, onConfirm) {
    ui.openModal(title, `
      <p style="margin:0;color:var(--muted);">${esc(message)}</p>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
        <button class="btn btn-ghost" id="cmCancel">Cancelar</button>
        <button class="btn btn-danger" id="cmOk">Confirmar</button>
      </div>
    `, (body) => {
      body.querySelector("#cmCancel").onclick = () => ui.closeModal();
      body.querySelector("#cmOk").onclick = () => { ui.closeModal(); onConfirm(); };
    });
  },
  applySettings() {
    const { theme, colorPreset, fontSize, zoom, sidebarWidth, density } = store.state.settings;
    document.documentElement.setAttribute("data-theme", theme || "dark");
    document.documentElement.setAttribute("data-preset", colorPreset || "cyber-mint");
    document.documentElement.setAttribute("data-density", density || "default");
    document.documentElement.style.setProperty("--font-scale", `${fontSize || 14}px`);
    const clampedW = Math.max(190, Math.min(400, Number(sidebarWidth) || 272));
    document.documentElement.style.setProperty("--sidebar-w", `${clampedW}px`);
    if (window.electronAPI?.setZoomFactor) window.electronAPI.setZoomFactor(zoom || 1);
    else document.body.style.zoom = String(zoom || 1);
  },
  playRoomEntryAnimation({ room, userName, projectCount, isHost = false }) {
    const ov = document.createElement("div");
    ov.className = "room-entry-overlay";
    ov.innerHTML = `
      <div class="room-entry-card">
        <div class="room-entry-ring">${svgIcon(isHost ? "radio" : "zap", 28)}</div>
        <div class="room-entry-title">${isHost ? "SALA HOSPEDADA" : "CONECTADO À SALA"}</div>
        <div class="room-entry-sub">${esc(room)} • ${esc(userName)}</div>
        <div style="font-size:13px;color:var(--muted);" id="entryStepMsg">
          ${isHost ? "Servidor WebSocket ativo e aguardando equipe..." : `Sincronizando ${projectCount} projeto(s) do Host...`}
        </div>
        <div class="room-entry-bar"><div class="room-entry-fill"></div></div>
      </div>
    `;
    document.body.appendChild(ov);
    setTimeout(() => {
      const m = ov.querySelector("#entryStepMsg");
      if (m) m.textContent = isHost ? "Sala pronta para receber conexões!" : "Tudo sincronizado em tempo real!";
    }, 800);
    setTimeout(() => {
      ov.classList.add("leaving");
      setTimeout(() => ov.remove(), 420);
    }, 1550);
  },
  openJoinRoomModal() {
    const s = store.state.settings;
    const sess = store.session;
    ui.openModal("Entrar em Sala Colaborativa", `
      <div class="info-banner">
        Ao conectar, sua visualização local será sincronizada com os dados reais da sala do Host. Peça o <strong>Token de Participante</strong> ao Host nas Configurações.
      </div>
      <div class="field"><label>Endereço do Host (WebSocket)</label><input type="text" id="jrUrl" value="${esc(s.collabUrl || "ws://localhost:8787")}" placeholder="ws://192.168.0.10:8787"></div>
      <div class="grid-2">
        <div class="field"><label>Nome da Sala</label><input type="text" id="jrRoom" value="${esc(s.collabRoom || "sala-producao")}"></div>
        <div class="field"><label>Senha da Sala (se houver)</label><input type="password" id="jrPass" value="" placeholder="Digite a senha..."></div>
      </div>
      <div class="field"><label>Token de Acesso (fornecido pelo Host)</label><input type="text" id="jrToken" value="" placeholder="Cole o token do host aqui..."></div>
      <div class="grid-2">
        <div class="field"><label>Seu Nome na Sala</label><input type="text" id="jrName" value="${esc(sess.name)}"></div>
        <div class="field"><label>Sua Cor</label><input type="color" id="jrColor" value="${esc(sess.color)}" style="height:36px;padding:2px;"></div>
      </div>
      <div id="jrErr" style="color:var(--danger);font-size:12.5px;display:none;"></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px;">
        <button class="btn btn-ghost" id="jrCancel">Cancelar</button>
        <button class="btn btn-neon" id="jrConnect">Conectar & Sincronizar</button>
      </div>
    `, (body) => {
      body.querySelector("#jrCancel").onclick = () => ui.closeModal();
      const btn = body.querySelector("#jrConnect");
      const errBox = body.querySelector("#jrErr");
      btn.onclick = async () => {
        const url = body.querySelector("#jrUrl").value.trim();
        const room = body.querySelector("#jrRoom").value.trim();
        const password = body.querySelector("#jrPass").value;
        const token = body.querySelector("#jrToken").value.trim();
        const name = body.querySelector("#jrName").value.trim() || "Convidado";
        const color = body.querySelector("#jrColor").value;

        errBox.style.display = "none";
        btn.disabled = true;
        btn.textContent = "Conectando...";

        store.session.name = name;
        store.session.color = color;
        s.collabUrl = url;
        s.collabRoom = room;

        const res = await collab.connectToRoom({ url, room, password, token, isHost: false });
        btn.disabled = false;
        btn.textContent = "Conectar & Sincronizar";

        if (!res.ok) {
          errBox.textContent = `✕ ${res.reason}`;
          errBox.style.display = "block";
          return;
        }

        const incomingProjects = res.state?.projects || [];
        store.state.projects = incomingProjects;
        store.state.activeProjectId = res.state?.activeProjectId || (incomingProjects[0]?.id || null);
        store.state.activeModule = "overview";
        store.save(false, false);

        ui.closeModal();
        ui.playRoomEntryAnimation({ room: res.room, userName: name, projectCount: incomingProjects.length, isHost: false });
      };
    });
  }
};

window.stageUi = ui;

function openProjectModal(existing = null, defaultTemplate = "blank") {
  const isEdit = Boolean(existing);
  let selectedTpl = defaultTemplate;

  ui.openModal(isEdit ? "Editar Projeto / Evento" : "Novo Projeto / Evento", `
    <div class="field"><label>Nome do Evento / Projeto</label><input type="text" id="npName" value="${esc(existing?.name || "")}" placeholder="Ex: Festival Neon 2027"></div>
    <div class="grid-2">
      <div class="field"><label>Tipo / Formato</label><input type="text" id="npType" value="${esc(existing?.type || "")}" placeholder="Show, Festival, Feira, Corporativo..."></div>
      <div class="field"><label>Data Prevista</label><input type="date" id="npDate" value="${esc(existing?.date || "")}"></div>
    </div>
    <div class="grid-2">
      <div class="field"><label>Cidade / Local</label><input type="text" id="npCity" value="${esc(existing?.city || "")}" placeholder="Ex: São Paulo, SP"></div>
      <div class="field"><label>Rótulo do Parceiro Financeiro</label><input type="text" id="npPartner" value="${esc(existing?.partnerLabel || "Parceiro / Terceiro")}"></div>
    </div>

    ${!isEdit ? `
      <div class="field">
        <label>Escolha o Modelo Inicial (Em Branco = 100% zerado)</label>
        <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;" id="npTplGrid">
          ${PROJECT_TEMPLATES.map(t => `
            <button type="button" class="tpl-card ${selectedTpl === t.id ? "selected" : ""}" data-tpl="${t.id}">
              <div style="font-weight:700;font-size:13px;margin-bottom:3px;display:flex;align-items:center;gap:6px;">${hasIcon(t.icon) ? svgIcon(t.icon, 14) : ""} ${esc(t.name)}</div>
              <div style="font-size:11.5px;color:var(--muted);line-height:1.4;">${esc(t.description)}</div>
            </button>
          `).join("")}
        </div>
      </div>
    ` : ""}

    <div style="display:flex;justify-content:space-between;gap:8px;margin-top:8px;">
      ${isEdit ? `<button class="btn btn-danger btn-sm" id="npDel">Excluir Projeto</button>` : `<span></span>`}
      <div style="display:flex;gap:8px;">
        <button class="btn btn-ghost" id="npCancel">Cancelar</button>
        <button class="btn btn-neon" id="npSave">${isEdit ? "Salvar" : "Criar Projeto"}</button>
      </div>
    </div>
  `, (body) => {
    body.querySelectorAll("[data-tpl]").forEach(btn => {
      btn.onclick = () => {
        selectedTpl = btn.dataset.tpl;
        body.querySelectorAll("[data-tpl]").forEach(x => x.classList.toggle("selected", x.dataset.tpl === selectedTpl));
      };
    });
    body.querySelector("#npCancel").onclick = () => ui.closeModal();
    const delBtn = body.querySelector("#npDel");
    if (delBtn) {
      delBtn.onclick = () => {
        ui.confirmModal("Excluir Projeto?", `Tem certeza que deseja excluir permanentemente "${existing.name}"?`, () => {
          store.state.projects = store.state.projects.filter(p => p.id !== existing.id);
          store.state.activeProjectId = store.state.projects[0]?.id || null;
          store.save(true);
          ui.toast("Projeto excluído.");
        });
      };
    }
    body.querySelector("#npSave").onclick = () => {
      const name = body.querySelector("#npName").value.trim();
      if (!name) return ui.toast("Informe o nome do projeto.");
      if (isEdit) {
        existing.name = name;
        existing.type = body.querySelector("#npType").value.trim() || existing.type;
        existing.date = body.querySelector("#npDate").value || existing.date;
        existing.city = body.querySelector("#npCity").value.trim() || existing.city;
        existing.partnerLabel = body.querySelector("#npPartner").value.trim() || "Parceiro / Terceiro";
      } else {
        const proj = createProjectFromTemplate(selectedTpl, {
          name,
          type: body.querySelector("#npType").value.trim(),
          date: body.querySelector("#npDate").value,
          city: body.querySelector("#npCity").value.trim(),
          partnerLabel: body.querySelector("#npPartner").value.trim()
        });
        store.state.projects.unshift(proj);
        store.state.activeProjectId = proj.id;
      }
      store.save(true);
      ui.closeModal();
      ui.toast(isEdit ? "Projeto atualizado!" : `Projeto "${name}" criado!`);
    };
  });
}

function renderEmptyWorkspace(root) {
  root.innerHTML = `
    <div class="card empty-workspace" style="max-width:860px;">
      <div style="margin-bottom:10px;color:var(--neon-cyan);">${svgIcon("sparkles", 34)}</div>
      <h2>WORKSPACE ZERADO</h2>
      <p style="color:var(--muted);margin:0 0 20px;">
        Comece um projeto 100% em branco, conecte-se à sala de um Host ou escolha um dos 5 templates didáticos abaixo:
      </p>
      <div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center;margin-bottom:22px;">
        <button class="btn btn-neon" id="emNewBlank">${svgIcon("plus", 14)} Projeto Em Branco (Zero)</button>
        <button class="btn" id="emJoinRoom">${svgIcon("zap", 14)} Entrar em Sala (Host)</button>
        <button class="btn btn-ghost" id="emLoadDemo">${svgIcon("package", 14)} Pacote Demo Completo (77 ações)</button>
      </div>
      <div class="grid-3" style="text-align:left;">
        ${PROJECT_TEMPLATES.filter(t => t.id !== "blank").map(t => `
          <button type="button" class="tpl-card" data-quick-tpl="${t.id}">
            <div style="font-weight:700;font-size:13.5px;margin-bottom:4px;display:flex;align-items:center;gap:6px;">${hasIcon(t.icon) ? svgIcon(t.icon, 14) : ""} ${esc(t.name)}</div>
            <div style="font-size:11.5px;color:var(--muted);line-height:1.45;">${esc(t.description)}</div>
          </button>
        `).join("")}
      </div>
    </div>
  `;
  root.querySelector("#emNewBlank").onclick = () => openProjectModal(null, "blank");
  root.querySelector("#emJoinRoom").onclick = () => ui.openJoinRoomModal();
  root.querySelector("#emLoadDemo").onclick = () => { store.loadDemoPack(); ui.toast("Pacote Demo carregado!"); };
  root.querySelectorAll("[data-quick-tpl]").forEach(btn => {
    btn.onclick = () => openProjectModal(null, btn.dataset.quickTpl);
  });
}

export function renderShell() {
  const { projects, layoutProfiles, activeModule } = store.state;
  const sess = store.session;
  const proj = store.getActiveProject();
  const prof = store.getActiveProfile();

  const pSel = document.getElementById("projectSelect");
  if (projects.length && proj) {
    pSel.innerHTML = projects.map(p => `<option value="${p.id}" ${p.id === proj.id ? "selected" : ""}>${esc(p.name)}</option>`).join("");
    document.getElementById("projectMeta").innerHTML = `<span>${esc(proj.type)}</span><span>${esc(proj.date)}</span>`;
  } else {
    pSel.innerHTML = `<option value="">— Nenhum projeto —</option>`;
    document.getElementById("projectMeta").innerHTML = `<span>Workspace zerado</span><span></span>`;
  }

  const lSel = document.getElementById("layoutProfileSelect");
  lSel.innerHTML = layoutProfiles.map(l => `<option value="${l.id}" ${l.id === prof.id ? "selected" : ""}>${esc(l.name)}</option>`).join("");

  // Sidebar Pinned Favorites
  const favBox = document.getElementById("sidebarFavsBox");
  if (favBox) {
    const favs = Array.isArray(proj?.sidebarFavorites) ? proj.sidebarFavorites : [];
    if (!favs.length) {
      favBox.style.display = "none";
      favBox.innerHTML = "";
    } else {
      favBox.style.display = "flex";
      favBox.innerHTML = `
        <div class="section-micro" style="margin-bottom:2px;"><span>${svgIcon("star", 10)} FAVORITOS (${favs.length})</span></div>
        ${favs.slice(0, 6).map(fv => `
          <div class="sidebar-fav-item" data-sfav-go="${esc(fv.id)}">
            <span style="display:inline-flex;align-items:center;gap:6px;min-width:0;flex:1;">
              ${hasIcon(fv.icon) ? svgIcon(fv.icon, 12) : svgIcon("star", 12)}
              <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(fv.label || fv.id)}</span>
            </span>
            <button type="button" class="tag-x" data-sfav-rm="${esc(fv.id)}" title="Desafixar">✕</button>
          </div>
        `).join("")}
      `;
      favBox.querySelectorAll("[data-sfav-go]").forEach(row => {
        row.onclick = (e) => {
          if (e.target.closest("[data-sfav-rm]")) return;
          const fv = favs.find(x => x.id === row.dataset.sfavGo);
          if (!fv) return;
          navigateTo(fv.module || "overview", fv.targetId || null, fv.options || {});
        };
      });
      favBox.querySelectorAll("[data-sfav-rm]").forEach(btn => {
        btn.onclick = (e) => {
          e.stopPropagation();
          const fv = favs.find(x => x.id === btn.dataset.sfavRm);
          if (fv && typeof store.toggleSidebarFavorite === "function") {
            store.toggleSidebarFavorite(proj, fv);
          } else if (proj) {
            proj.sidebarFavorites = favs.filter(x => x.id !== btn.dataset.sfavRm);
            store.save(true);
          }
        };
      });
    }
  }

  const visibleModules = prof.modules.map(id => MODULE_CATALOG.find(m => m.id === id)).filter(Boolean);
  const counts = proj ? {
    tasks: (proj.tasks || []).length,
    finance: (proj.finance?.ledger || []).length,
    crm: (proj.crm || []).length,
    calendar: (proj.calendar || []).length,
    notes: (proj.notes || []).length,
    "rich-templates": (store.state.richTemplates || []).length,
    files: (proj.files || []).length
  } : { "rich-templates": (store.state.richTemplates || []).length };

  const nav = document.getElementById("navList");
  nav.innerHTML = visibleModules.map(m => `
    <button class="nav-item ${activeModule === m.id ? "active" : ""}" data-mod="${m.id}" data-collab-id="nav-${m.id}">
      <span style="display:inline-flex;align-items:center;gap:8px;min-width:0;">${hasIcon(m.icon) ? svgIcon(m.icon, 15) : ""} <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(m.label)}</span></span>
      ${counts[m.id] !== undefined ? `<span class="nav-pill">${counts[m.id]}</span>` : ""}
    </button>
  `).join("");
  nav.querySelectorAll("[data-mod]").forEach(btn => {
    btn.onclick = () => {
      store.state.activeModule = btn.dataset.mod;
      collab.broadcastModuleChange(btn.dataset.mod);
      document.getElementById("appShell").classList.remove("mobile-open");
      store.save(false);
    };
  });

  const av = document.getElementById("userAvatar");
  av.textContent = (sess.name || "P").slice(0, 1).toUpperCase();
  av.style.background = sess.color || "#00f0b5";
  document.getElementById("userName").textContent = sess.name || "Produtor(a)";

  const modMeta = MODULE_CATALOG.find(m => m.id === activeModule) || MODULE_CATALOG[0];
  document.getElementById("pageTitle").textContent = modMeta.label;
  document.getElementById("pageSubtitle").textContent = proj ? `${proj.name}${proj.city ? " • " + proj.city : ""}` : "Nenhum projeto ativo";

  const topBtn = document.getElementById("btnTopAction");
  if (!proj && activeModule !== "settings" && activeModule !== "rich-templates") {
    topBtn.textContent = "+ Novo Projeto";
    topBtn.onclick = () => openProjectModal(null, "blank");
  } else {
    const actionMap = {
      overview: ["+ Nova Tarefa", () => openTaskModal(null, ui)],
      team: ["+ Nova Tarefa", () => openTaskModal(null, ui)],
      tasks: ["+ Nova Tarefa", () => openTaskModal(null, ui)],
      finance: ["+ Novo Lançamento", () => openNewFinanceModal(ui)],
      crm: ["+ Novo Contato", () => openCrmModal(null, ui)],
      calendar: ["+ Novo Marco", () => openNewCalEventModal(ui)],
      notes: ["+ Nova Nota", () => createNewNote(ui)],
      "rich-templates": ["+ Novo Template", () => openRichTemplateEditor(null, ui)],
      files: ["+ Novo Arquivo/Link", () => openNewFileModal(ui)],
      tags: ["+ Nova Tag", () => openNewTagModal(ui)],
      ai: ["+ Nova Tarefa", () => openTaskModal(null, ui)],
      settings: ["+ Novo Projeto", () => openProjectModal(null, "blank")]
    };
    const [lbl, fn] = actionMap[activeModule] || ["+ Novo Projeto", () => openProjectModal(null, "blank")];
    topBtn.textContent = lbl;
    topBtn.onclick = fn;
  }

  const root = document.getElementById("moduleRoot");
  // Dispose previous module's scoped global listeners & timers before mounting next view
  moduleLifecycle.dispose();

  runInModuleBoundary(
    root,
    activeModule,
    () => {
      if (activeModule === "settings") renderSettings(root, ui, appInfo, updaterState);
      else if (activeModule === "rich-templates") renderRichTemplates(root, ui);
      else if (!proj) renderEmptyWorkspace(root);
      else if (activeModule === "overview") renderOverview(root, ui);
      else if (activeModule === "team") renderTeam(root, ui);
      else if (activeModule === "tags") renderTags(root, ui);
      else if (activeModule === "ai") renderAiChat(root, ui, appInfo);
      else if (activeModule === "tasks") renderTasks(root, ui);
      else if (activeModule === "finance") renderFinance(root, ui);
      else if (activeModule === "crm") renderCrm(root, ui);
      else if (activeModule === "calendar") renderCalendar(root, ui);
      else if (activeModule === "notes") renderNotes(root, ui);
      else if (activeModule === "files") renderFiles(root, ui);
    },
    {
      moduleLabel: modMeta.label,
      canUndo: store.canUndo(),
      onRetry: () => renderShell(),
      onUndo: () => {
        const res = store.undo();
        if (res?.ok) {
          ui.toast(`Desfeito: ${res.label || "última ação"}`);
          renderShell();
        }
      },
      onEmergencyBackup: () => {
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        downloadJsonFile(`stageos-emergency-backup-${stamp}.json`, store.state);
        ui.toast("Backup emergencial baixado com sucesso.");
      }
    }
  );

  collab.renderHighlights();
  collab.renderHub();
  cloudSync.renderAccountIndicators();
  pwaManager.renderConnectivityIndicator();
}

// Navigation helpers
export function navigateTo(moduleId, targetId = null, options = {}) {
  const targetMod = options.chatUser ? "ai" : moduleId;
  if (targetMod === "settings" && options.settingsTab) {
    setSettingsActiveTab(options.settingsTab);
  }
  if (options.noteId && typeof setActiveNoteId === "function") {
    setActiveNoteId(options.noteId);
  }
  if (options.ownerFilter !== undefined && typeof setTasksOwnerFilter === "function") {
    setTasksOwnerFilter(options.ownerFilter);
  }
  if (options.crmSearch !== undefined && typeof setCrmSearchFilter === "function") {
    setCrmSearchFilter(options.crmSearch);
  }
  store.state.activeModule = targetMod;
  collab.broadcastModuleChange(targetMod);
  document.getElementById("appShell")?.classList.remove("mobile-open");
  store.save(false);

  if (options.chatUser && typeof openDirectMessageWith === "function") {
    setTimeout(() => openDirectMessageWith(options.chatUser, ui), 40);
  }
  if (options.createTaskForOwner && typeof openTaskModal === "function") {
    setTimeout(() => openTaskModal(null, ui, { prefillOwner: options.createTaskForOwner }), 50);
  }

  if (targetId) {
    setTimeout(() => {
      const el = document.querySelector(`[data-collab-id="${CSS.escape(targetId)}"]`) ||
        document.querySelector(`[data-task-id="${CSS.escape(String(targetId).replace(/^task-/, ""))}"]`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.classList.add("collab-ping");
        setTimeout(() => el.classList.remove("collab-ping"), 1500);
      } else {
        ui.toast("O item chamado não está visível nesta tela.");
      }
    }, 120);
  }
}

window.navigateTo = navigateTo;

function navigateToPeer(peer) {
  if (!peer) return;
  const targetMod = peer.module || "overview";
  navigateTo(targetMod, peer.targetId || null);
  ui.toast(`Visualizando onde ${peer.user?.name || "Colab"} está (${targetMod}).`);
}

// Static shell bindings (bound ONCE)
document.getElementById("projectSelect").onchange = (e) => { if (e.target.value) { store.state.activeProjectId = e.target.value; store.save(false); } };
document.getElementById("layoutProfileSelect").onchange = (e) => { store.state.activeProfileId = e.target.value; store.save(false); };
document.getElementById("btnNewProject").onclick = () => openProjectModal(null, "blank");
document.getElementById("btnEditProject").onclick = () => { const p = store.getActiveProject(); if (p) openProjectModal(p); else ui.toast("Crie um projeto primeiro."); };
document.getElementById("btnOpenLogin").onclick = () => cloudSync.openAccountModal();
document.getElementById("btnTestCollabTop").onclick = () => ui.openJoinRoomModal();
document.getElementById("btnQuickTheme").onclick = () => {
  store.state.settings.theme = store.state.settings.theme === "dark" ? "light" : "dark";
  ui.applySettings();
  store.save(false);
};
document.getElementById("btnToggleSidebar").onclick = () => {
  const shell = document.getElementById("appShell");
  if (window.innerWidth <= 900) shell.classList.toggle("mobile-open");
  else shell.classList.toggle("sidebar-collapsed");
};
document.getElementById("btnCloseSidebar").onclick = () => document.getElementById("appShell").classList.remove("mobile-open");
document.getElementById("btnCloseModal").onclick = () => ui.closeModal();
document.getElementById("modalBackdrop").onclick = (e) => { if (e.target.id === "modalBackdrop") ui.closeModal(); };

// Topbar utilities dropdown popover & cloud invite trigger
(() => {
  const btnUtil = document.getElementById("btnTopUtilities");
  const menuUtil = document.getElementById("topbarUtilitiesMenu");
  const wrapUtil = document.getElementById("topbarMenuWrap");
  const closeUtil = () => {
    menuUtil?.classList.remove("open");
    btnUtil?.setAttribute("aria-expanded", "false");
    btnUtil?.classList.remove("active");
  };
  if (btnUtil && menuUtil) {
    btnUtil.onclick = (e) => {
      e.stopPropagation();
      const willOpen = !menuUtil.classList.contains("open");
      if (willOpen) {
        menuUtil.classList.add("open");
        btnUtil.setAttribute("aria-expanded", "true");
        btnUtil.classList.add("active");
      } else {
        closeUtil();
      }
    };
    menuUtil.addEventListener("click", () => {
      setTimeout(closeUtil, 0);
    });
    document.addEventListener("click", (e) => {
      if (menuUtil.classList.contains("open") && !wrapUtil?.contains(e.target)) {
        closeUtil();
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && menuUtil.classList.contains("open")) closeUtil();
    });
  }
  const btnInvite = document.getElementById("btnCloudInviteTop");
  if (btnInvite) {
    btnInvite.onclick = () => {
      if (typeof cloudSync.openShareModal === "function") {
        cloudSync.openShareModal();
      } else {
        cloudSync.openAccountModal();
      }
    };
  }
})();

// Draggable Sidebar Resizer (190px..400px, persisted to store.state.settings.sidebarWidth)
function initSidebarResizer() {
  const handle = document.getElementById("sidebarResizeHandle");
  const shell = document.getElementById("appShell");
  if (!handle || !shell) return;

  const MIN_W = 190;
  const MAX_W = 400;
  const DEFAULT_W = 272;

  const applyWidth = (w) => {
    const clamped = Math.round(Math.max(MIN_W, Math.min(MAX_W, w)));
    document.documentElement.style.setProperty("--sidebar-w", `${clamped}px`);
    return clamped;
  };

  let dragging = false;
  let currentW = Number(store.state.settings.sidebarWidth) || DEFAULT_W;

  const startDrag = (e) => {
    if (window.innerWidth <= 900 || shell.classList.contains("sidebar-collapsed")) return;
    e.preventDefault();
    dragging = true;
    handle.classList.add("dragging");
    shell.classList.add("resizing-sidebar");
    document.body.classList.add("sidebar-resizing");
    if (e.pointerId !== undefined && handle.setPointerCapture) {
      try { handle.setPointerCapture(e.pointerId); } catch (_) {}
    }

    const onMove = (ev) => {
      if (!dragging) return;
      currentW = applyWidth(ev.clientX);
    };

    const onUp = (ev) => {
      if (!dragging) return;
      dragging = false;
      handle.classList.remove("dragging");
      shell.classList.remove("resizing-sidebar");
      document.body.classList.remove("sidebar-resizing");
      if (ev.pointerId !== undefined && handle.releasePointerCapture) {
        try { handle.releasePointerCapture(ev.pointerId); } catch (_) {}
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      store.state.settings.sidebarWidth = currentW;
      store.save(false, true);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  handle.addEventListener("pointerdown", startDrag);
  handle.addEventListener("dblclick", () => {
    currentW = applyWidth(DEFAULT_W);
    store.state.settings.sidebarWidth = currentW;
    store.save(false, true);
    ui.toast("Largura da barra lateral restaurada.");
  });

  // Responsive narrow-window guard: auto-clear mobile drawer when growing above 900px
  window.addEventListener("resize", () => {
    if (window.innerWidth > 900 && shell.classList.contains("mobile-open")) {
      shell.classList.remove("mobile-open");
    }
  });

  // Close mobile sidebar drawer when clicking outside sidebar
  document.addEventListener("click", (e) => {
    if (window.innerWidth <= 900 && shell.classList.contains("mobile-open")) {
      if (!e.target.closest("#sidebar") && !e.target.closest("#btnToggleSidebar") && !e.target.closest(".stage-mobile-nav")) {
        shell.classList.remove("mobile-open");
        document.documentElement.classList.remove("stage-drawer-open");
        document.getElementById("stageMobileDrawerBackdrop")?.classList.remove("open");
      }
    }
  });
}
initSidebarResizer();

let peerMenuEl = null;
function closePeerMenu() { if (peerMenuEl) { peerMenuEl.remove(); peerMenuEl = null; } }
document.addEventListener("click", (e) => {
  if (peerMenuEl && !peerMenuEl.contains(e.target) && !e.target.closest(".peer-chip")) closePeerMenu();
});

store.subscribe((_state, shouldBroadcast, silent) => {
  if (!silent) renderShell();
  if (shouldBroadcast) collab.broadcastProjects();
});

collab.init({
  onPeersChange: (peers, wsOn, room) => {
    const strip = document.getElementById("peersStrip");
    if (strip) {
      strip.innerHTML = peers.map(p => {
        const modLabel = MODULE_CATALOG.find(m => m.id === p.module)?.label || p.module || "Navegando";
        return `
          <div class="peer-chip-wrap">
            <div class="peer-chip" data-peer-click="${esc(p.id)}" style="background:${p.user?.color || "#ff2a85"}">${esc((p.user?.name || "C").slice(0, 1).toUpperCase())}</div>
            <div class="peer-tooltip">
              <strong>${esc(p.user?.name || "Colaborador")}</strong>
              <div style="color:var(--neon-cyan);margin-top:2px;">${svgIcon("map-pin", 11)} Aba: ${esc(modLabel)}</div>
              <div style="color:var(--muted);font-size:10.5px;margin-top:2px;">${p.selectionText ? `Sel: "${esc(p.selectionText)}"` : (p.targetId ? `Foco: ${esc(p.targetId)}` : "Online na sala")}</div>
              <div style="color:var(--muted);font-size:10px;margin-top:4px;">Clique para opções ▾</div>
            </div>
          </div>
        `;
      }).join("");

      strip.querySelectorAll("[data-peer-click]").forEach(chip => {
        chip.onclick = (e) => {
          e.stopPropagation();
          closePeerMenu();
          const peer = collab.peers.get(chip.dataset.peerClick);
          if (!peer) return;
          const rect = chip.getBoundingClientRect();
          peerMenuEl = document.createElement("div");
          peerMenuEl.className = "peer-action-menu glass-strong";
          peerMenuEl.style.top = `${rect.bottom + 8}px`;
          peerMenuEl.style.left = `${Math.max(10, Math.min(window.innerWidth - 230, rect.left - 140))}px`;
          peerMenuEl.innerHTML = `
            <div style="font-size:12px;font-weight:700;padding:2px 6px;border-bottom:1px solid var(--border);margin-bottom:3px;">${esc(peer.user?.name || "Colaborador")}</div>
            <button class="btn btn-sm btn-neon" id="pmGoPeer">${svgIcon("eye", 13)} Ir até onde está</button>
            <button class="btn btn-sm" id="pmChatPeer">${svgIcon("mail", 13)} Chat Privado (DM)</button>
          `;
          document.body.appendChild(peerMenuEl);
          peerMenuEl.querySelector("#pmGoPeer").onclick = () => { closePeerMenu(); navigateToPeer(peer); };
          peerMenuEl.querySelector("#pmChatPeer").onclick = () => { closePeerMenu(); openDirectMessageWith(peer.user?.name, ui); };
        };
      });
    }

    const statusEl = document.getElementById("collabStatusText");
    if (statusEl) {
      statusEl.innerHTML = wsOn
        ? `<span class="dot"></span> Sala: ${esc(room)} • ${peers.length + 1} online`
        : `<span class="dot" style="background:var(--muted);box-shadow:none;"></span> Offline (local)`;
    }
  },
  onRemoteState: (remoteProjects, activePid, meta = {}) => {
    if (!Array.isArray(remoteProjects)) return;
    const selfId = store.session.userId || store.session.sessionId;
    if (collab.isHost) {
      // O Host é autoritativo para identidade/cargos, mas aceita edições de dados dos convidados.
      if (meta.fromHost === true && meta.fromUserId === selfId) return;
      store.state.projects = mergeProjectsFromPeer(store.state.projects, remoteProjects, selfId);
      store.save(false, false);
      const ae = typeof document !== "undefined" ? document.activeElement : null;
      const editing = ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.isContentEditable);
      if (store.state.activeModule === "team" || !editing) renderShell();
      return;
    }
    // Convidado só aceita snapshots do Host (evita um convidado sobrescrever outro).
    if (meta.fromHost === false) return;
    applyRoomState({ projects: remoteProjects, activeProjectId: activePid });
    store.save(false, false);
  },
  onNavigateToPeer: navigateToPeer,
  onRemoteTaskEdit: (patch) => applyRemoteCoedit(patch),
  onAiEvent: (msg) => handleIncomingAiEvent(msg),
  onTeamEvent: (msg) => handleIncomingTeamEvent(msg),
  onCallHere: (msg) => {
    const label = msg.label || MODULE_CATALOG.find(m => m.id === msg.module)?.label || msg.module;
    const fromName = msg.from?.name || "Alguém da equipe";
    notifyCall(`${fromName} chamou você`, `Ir para: ${label}`, {
      module: msg.module || "overview",
      targetId: msg.targetId || null
    });
    ui.toast(`${fromName} chamou você para ${label}.`);
  },
  onMentionAll: (msg) => {
    notifyInfo(`@all • ${msg.from?.name || "Equipe"}`, String(msg.text || "Mencionou toda a equipe.").slice(0, 140));
  },
  onProfileUpdate: () => {
    if (store.state.activeModule === "team") renderShell();
  }
});

function openOnboardingModal() {
  const s = store.state.settings;
  const u = store.state.user;
  let chosenPreset = s.colorPreset || "cyber-mint";
  let chosenTheme = s.theme || "dark";

  ui.openModal("Bem-vindo ao STAGE//OS — Configurar Perfil", `
    <div class="info-banner">
      Configure rapidamente como você aparece na equipe e o visual do app. Você pode alterar tudo depois em <strong>Configurações</strong>.
    </div>
    <div class="grid-2">
      <div class="field"><label>Seu Nome</label><input type="text" id="obName" value="${esc(u.name === "Produtor(a)" ? "" : u.name)}" placeholder="Ex: Dy Fuchs"></div>
      <div class="field"><label>Sua Cor na Equipe</label><input type="color" id="obColor" value="${esc(u.color || "#00f0b5")}" style="height:38px;padding:2px;"></div>
    </div>
    <div class="grid-2">
      <div class="field"><label>Modo Visual</label>
        <select id="obTheme">
          <option value="dark" ${chosenTheme === "dark" ? "selected" : ""}>Dark Neon</option>
          <option value="light" ${chosenTheme === "light" ? "selected" : ""}>Light Claro</option>
        </select>
      </div>
      <div class="field"><label>Perfil de Módulos</label>
        <select id="obProf">
          ${store.state.layoutProfiles.map(l => `<option value="${esc(l.id)}" ${l.id === store.state.activeProfileId ? "selected" : ""}>${esc(l.name)}</option>`).join("")}
        </select>
      </div>
    </div>
    <div class="field">
      <label>Preset de Cores</label>
      <div class="preset-swatch-grid">
        ${COLOR_PRESETS.map(pr => `
          <button type="button" class="preset-pill ${chosenPreset === pr.id ? "active" : ""}" data-ob-preset="${pr.id}">
            <span class="preset-dot" style="background:linear-gradient(135deg,${pr.c1},${pr.c2});"></span>
            ${esc(pr.name)}
          </button>
        `).join("")}
      </div>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:10px;">
      <button type="button" class="btn btn-ghost" id="obSkip">Pular por enquanto</button>
      <button type="button" class="btn btn-neon" id="obSave">Salvar e Começar</button>
    </div>
  `, (body) => {
    body.querySelectorAll("[data-ob-preset]").forEach(btn => {
      btn.onclick = () => {
        chosenPreset = btn.dataset.obPreset;
        s.colorPreset = chosenPreset;
        ui.applySettings();
        body.querySelectorAll("[data-ob-preset]").forEach(x => x.classList.toggle("active", x.dataset.obPreset === chosenPreset));
      };
    });
    body.querySelector("#obTheme").onchange = (e) => {
      chosenTheme = e.target.value;
      s.theme = chosenTheme;
      ui.applySettings();
    };
    body.querySelector("#obSkip").onclick = () => {
      store.state.onboardingDone = true;
      store.save(false);
      ui.closeModal();
    };
    body.querySelector("#obSave").onclick = () => {
      const name = body.querySelector("#obName").value.trim() || "Produtor(a)";
      const color = body.querySelector("#obColor").value || "#00f0b5";
      store.state.user.name = name;
      store.state.user.color = color;
      store.session.name = name;
      store.session.color = color;
      if (!hasAccount()) {
        store.createAccount({ name, color, email: "" });
      } else {
        store.updateAccountProfile({ name, color });
      }
      store.state.activeProfileId = body.querySelector("#obProf").value;
      store.state.onboardingDone = true;
      store.save(false);
      ui.closeModal();
      ui.toast(`Bem-vindo(a), ${name}!`);
    };
  });
}

// ==================== COMMAND PALETTE (Ctrl+K) & GLOBAL SEARCH ====================
let cmdBackdropEl = null;

function closeCommandPalette() {
  if (cmdBackdropEl) {
    cmdBackdropEl.remove();
    cmdBackdropEl = null;
  }
}

function buildGlobalSearchItems(query) {
  const q = String(query || "").trim().toLowerCase();
  const proj = store.getActiveProject();
  const results = [];
  const push = (group, icon, title, sub, kbd, action) => {
    if (q) {
      const hay = `${group} ${title} ${sub}`.toLowerCase();
      if (!hay.includes(q)) return;
    }
    results.push({ group, icon, title, sub, kbd, action });
  };

  // Quick Actions
  push("Ações Rápidas", "plus", "Nova Tarefa", "Abrir editor flutuante de tarefa", "", () => openTaskModal(null, ui));
  push("Ações Rápidas", "crm", "Novo Contato CRM", "Adicionar artista, fornecedor ou parceiro", "", () => openCrmModal(null, ui));
  push("Ações Rápidas", "notes", "Nova Anotação / Ata", "Criar nota rica no projeto", "", () => { navigateTo("notes"); createNewNote(ui); });
  push("Ações Rápidas", "finance", "Novo Lançamento Financeiro", "Registrar entrada ou saída", "", () => openNewFinanceModal(ui));
  push("Ações Rápidas", "calendar", "Novo Marco no Calendário", "Agendar data importante", "", () => openNewCalEventModal(ui));
  push("Ações Rápidas", "templates", "Novo Template Rich Text", "Criar modelo /comando reutilizável", "", () => openRichTemplateEditor(null, ui));
  push("Ações Rápidas", "trash", "Abrir Lixeira (30 dias)", "Restaurar itens excluídos recentemente", "", () => ui.openTrashModal());
  push("Ações Rápidas", "keyboard", "Atalhos de Teclado", "Ver e personalizar atalhos", "?", () => ui.openShortcutsModal());
  push("Ações Rápidas", "sun-moon", "Alternar Tema Claro / Escuro", "Mudar aparência do app", "", () => {
    store.state.settings.theme = store.state.settings.theme === "dark" ? "light" : "dark";
    ui.applySettings();
    store.save(false);
  });
  if (store.canUndo?.()) {
    push("Ações Rápidas", "undo", "Desfazer última ação", "Reverter alteração recente", "Ctrl+Z", () => {
      const r = store.undo();
      if (r?.ok) ui.toast(`Desfeito: ${r.label || "ação"}`);
    });
  }
  if (store.canRedo?.()) {
    push("Ações Rápidas", "redo", "Refazer ação", "Reaplicar alteração desfeita", "Ctrl+Y", () => {
      const r = store.redo();
      if (r?.ok) ui.toast(`Refeito: ${r.label || "ação"}`);
    });
  }

  // Modules / Tabs
  MODULE_CATALOG.forEach(m => {
    push("Abas & Módulos", m.icon, m.label, `Ir para ${m.label}`, "", () => navigateTo(m.id));
  });

  // Rich Text Templates
  (store.state.richTemplates || []).forEach(tpl => {
    push("Templates Rich Text", "templates", tpl.name || tpl.slash, `${tpl.slash || ""} • ${tpl.category || "Geral"}`, "", () => {
      navigateTo("rich-templates");
    });
  });

  if (proj) {
    // Tasks
    (proj.tasks || []).slice(0, q ? 120 : 6).forEach(t => {
      push("Tarefas", "tasks", `${t.id}: ${t.title}`, `${t.priority || "Média"} • ${(t.owners || []).join(", ") || t.owner || "Sem responsável"}`, "", () => {
        navigateTo("tasks", `task-${t.id}`);
        setTimeout(() => openTaskModal(t, ui), 90);
      });
    });
    // CRM Contacts
    (proj.crm || []).slice(0, q ? 100 : 5).forEach(c => {
      push("CRM & Contatos", "crm", c.name, `${c.category || ""} • ${c.status || ""} ${c.phone || c.email || ""}`.trim(), "", () => {
        navigateTo("crm", null, { crmSearch: c.name });
      });
    });
    // Notes
    (proj.notes || []).slice(0, q ? 80 : 5).forEach(n => {
      push("Anotações & Atas", "notes", n.title, `${n.category || "Ata"} • ${n.updatedAt || ""}`, "", () => {
        navigateTo("notes", null, { noteId: n.id });
      });
    });
    // Files
    (proj.files || []).slice(0, q ? 80 : 4).forEach(f => {
      push("Arquivos & Links", "files", f.name, `${f.category || ""} • ${f.url || ""}`.trim(), "", () => {
        navigateTo("files", `file-${f.id}`);
      });
    });
    // Finance
    (proj.finance?.ledger || []).slice(0, q ? 100 : 5).forEach(l => {
      push("Financeiro", "finance", l.desc || l.id, `${fmtBRL(l.amount || 0)} • ${l.date || ""} • ${l.payer || ""}`, "", () => {
        navigateTo("finance", `fin-${l.id}`);
      });
    });
    // Messages
    if (q) {
      (proj.aiChat?.general || []).slice(-80).forEach(m => {
        const snippet = String(m.content || "").slice(0, 80);
        push("Mensagens", "messages", `${m.authorName || "Mensagem"}: ${snippet}`, `Geral • ${m.ts || ""}`, "", () => navigateTo("ai"));
      });
      (proj.aiChat?.groups || []).forEach(g => {
        (g.messages || []).slice(-40).forEach(m => {
          const snippet = String(m.content || "").slice(0, 80);
          push("Mensagens", "messages", `${m.authorName || "Mensagem"}: ${snippet}`, `${g.name || "Grupo"} • ${m.ts || ""}`, "", () => navigateTo("ai"));
        });
      });
    }
    // Tags
    const tagSet = new Set();
    (proj.customTags || []).forEach(t => tagSet.add(typeof t === "string" ? t : t.name));
    (proj.tasks || []).forEach(t => (t.tags || []).forEach(x => tagSet.add(x)));
    (proj.crm || []).forEach(c => (c.tags || []).forEach(x => tagSet.add(x)));
    Array.from(tagSet).filter(Boolean).slice(0, q ? 60 : 5).forEach(tg => {
      push("Tags", "tags", `#${tg}`, "Filtrar e ver itens com esta tag", "", () => navigateTo("tags"));
    });
  }

  return results.slice(0, 45);
}

function openCommandPaletteModal() {
  if (cmdBackdropEl) {
    closeCommandPalette();
    return;
  }
  let activeIdx = 0;
  let currentItems = [];

  cmdBackdropEl = document.createElement("div");
  cmdBackdropEl.className = "cmd-palette-backdrop";
  cmdBackdropEl.id = "cmdPaletteBackdrop";
  cmdBackdropEl.innerHTML = `
    <div class="cmd-palette" role="dialog" aria-modal="true" aria-label="Paleta de Comandos e Busca Global">
      <div class="cmd-palette-head">
        <span style="color:var(--neon-cyan);">${svgIcon("search", 17)}</span>
        <input type="text" class="cmd-palette-input" id="cmdPaletteInp" placeholder="Buscar tarefas, contatos, notas, finanças, mensagens, templates ou comandos...">
        <span class="kbd-chip">ESC</span>
      </div>
      <div class="cmd-palette-list" id="cmdPaletteList"></div>
    </div>
  `;
  document.body.appendChild(cmdBackdropEl);

  const inp = cmdBackdropEl.querySelector("#cmdPaletteInp");
  const listEl = cmdBackdropEl.querySelector("#cmdPaletteList");

  const renderList = () => {
    currentItems = buildGlobalSearchItems(inp.value);
    if (activeIdx >= currentItems.length) activeIdx = 0;
    if (!currentItems.length) {
      listEl.innerHTML = `<div style="padding:28px;text-align:center;color:var(--muted);font-size:13px;">Nenhum resultado encontrado para "${esc(inp.value)}".</div>`;
      return;
    }
    let lastGroup = "";
    listEl.innerHTML = currentItems.map((it, idx) => {
      const grpHeader = it.group !== lastGroup ? `<div class="cmd-palette-group">${esc(it.group)}</div>` : "";
      lastGroup = it.group;
      return `
        ${grpHeader}
        <button type="button" class="cmd-palette-item ${idx === activeIdx ? "active" : ""}" data-cmd-idx="${idx}">
          <div class="cmd-palette-item-main">
            <span style="color:var(--neon-cyan);">${hasIcon(it.icon) ? svgIcon(it.icon, 15) : svgIcon("sparkles", 15)}</span>
            <div style="min-width:0;flex:1;">
              <div class="cmd-palette-item-title">${esc(it.title)}</div>
              ${it.sub ? `<div class="cmd-palette-item-sub">${esc(it.sub)}</div>` : ""}
            </div>
          </div>
          ${it.kbd ? `<span class="cmd-palette-kbd">${esc(it.kbd)}</span>` : ""}
        </button>
      `;
    }).join("");

    listEl.querySelectorAll("[data-cmd-idx]").forEach(btn => {
      btn.onclick = () => {
        const item = currentItems[Number(btn.dataset.cmdIdx)];
        closeCommandPalette();
        item?.action?.();
      };
    });
    const activeEl = listEl.querySelector(".cmd-palette-item.active");
    if (activeEl) activeEl.scrollIntoView({ block: "nearest" });
  };

  inp.oninput = () => { activeIdx = 0; renderList(); };
  inp.onkeydown = (e) => {
    if (e.key === "Escape") { e.preventDefault(); closeCommandPalette(); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); activeIdx = (activeIdx + 1) % Math.max(1, currentItems.length); renderList(); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); activeIdx = (activeIdx - 1 + Math.max(1, currentItems.length)) % Math.max(1, currentItems.length); renderList(); return; }
    if (e.key === "Enter" && currentItems[activeIdx]) {
      e.preventDefault();
      const item = currentItems[activeIdx];
      closeCommandPalette();
      item?.action?.();
    }
  };
  cmdBackdropEl.onclick = (e) => { if (e.target === cmdBackdropEl) closeCommandPalette(); };

  renderList();
  setTimeout(() => inp.focus(), 20);
}

// ==================== QUICK ADD GLOBAL MODAL (Ctrl+Shift+N) ====================
function openQuickAddModalDialog() {
  if (!store.getActiveProject()) return ui.toast("Crie ou selecione um projeto primeiro.");
  const items = [
    { id: "task",    icon: "tasks",    label: "Nova Tarefa",      run: () => openTaskModal(null, ui) },
    { id: "crm",     icon: "crm",      label: "Novo Contato CRM", run: () => openCrmModal(null, ui) },
    { id: "finance", icon: "finance",  label: "Novo Lançamento",  run: () => openNewFinanceModal(ui) },
    { id: "cal",     icon: "calendar", label: "Novo Evento",      run: () => openNewCalEventModal(ui) },
    { id: "note",    icon: "notes",    label: "Nova Anotação",    run: () => { navigateTo("notes"); createNewNote(ui); } },
    { id: "file",    icon: "files",    label: "Novo Arquivo",     run: () => openNewFileModal(ui) }
  ];
  ui.openModal("Criação Rápida Global (Ctrl+Shift+N)", `
    <div class="quick-add-grid">
      ${items.map(it => `
        <button type="button" class="quick-add-btn" data-qa-create="${it.id}">
          ${svgIcon(it.icon, 22)}
          <span>${esc(it.label)}</span>
        </button>
      `).join("")}
    </div>
  `, (body) => {
    body.querySelectorAll("[data-qa-create]").forEach(btn => {
      btn.onclick = () => {
        const it = items.find(x => x.id === btn.dataset.qaCreate);
        ui.closeModal();
        it?.run?.();
      };
    });
  });
}

// ==================== PROJECT PHASES MANAGER MODAL ====================
function openPhasesManagerDialog() {
  const proj = store.getActiveProject();
  if (!proj) return ui.toast("Crie ou selecione um projeto primeiro.");

  const render = (body) => {
    const phases = typeof store.getProjectPhases === "function"
      ? store.getProjectPhases(proj)
      : (proj.phases || []);

    body.innerHTML = `
      <div class="info-banner">Organize as fases do evento. Elas ficam disponíveis em Tarefas, Calendário, Anotações e Financeiro.</div>
      <div style="display:flex;flex-direction:column;gap:7px;max-height:46vh;overflow-y:auto;">
        ${phases.map((ph, idx) => `
          <div style="display:grid;grid-template-columns:34px 1fr auto auto auto;gap:6px;align-items:center;padding:7px 9px;border:1px solid var(--border);border-radius:9px;background:rgba(255,255,255,0.03);">
            <input type="color" data-ph-color="${esc(ph.id)}" value="${esc(ph.color || "#00f0b5")}" style="width:30px;height:30px;padding:1px;">
            <input type="text" data-ph-name="${esc(ph.id)}" value="${esc(ph.name)}" style="padding:5px 8px;font-size:12.5px;">
            <button type="button" class="icon-btn" style="width:26px;height:26px;" data-ph-up="${idx}" ${idx === 0 ? "disabled" : ""}>▲</button>
            <button type="button" class="icon-btn" style="width:26px;height:26px;" data-ph-dn="${idx}" ${idx === phases.length - 1 ? "disabled" : ""}>▼</button>
            <button type="button" class="icon-btn" style="width:26px;height:26px;" data-ph-del="${esc(ph.id)}" ${phases.length <= 1 ? "disabled" : ""}>${svgIcon("trash", 12)}</button>
          </div>
        `).join("")}
      </div>
      <div style="display:flex;gap:6px;margin-top:6px;">
        <input type="text" id="newPhaseNameInp" placeholder="Nova fase (ex: 05 — Desmontagem)" style="flex:1;">
        <input type="color" id="newPhaseColorInp" value="#38bdf8" style="width:40px;height:36px;padding:2px;">
        <button type="button" class="btn btn-neon btn-sm" id="btnAddPhase">+ Adicionar</button>
      </div>
      <div style="display:flex;justify-content:flex-end;margin-top:8px;">
        <button type="button" class="btn btn-ghost btn-sm" id="btnClosePhases">Concluir</button>
      </div>
    `;

    body.querySelectorAll("[data-ph-name]").forEach(inp => {
      inp.onchange = () => {
        const ph = phases.find(x => x.id === inp.dataset.phName);
        if (!ph || !inp.value.trim()) return;
        ph.name = inp.value.trim();
        store.upsertProjectPhase?.(proj, ph);
        store.save(true);
      };
    });
    body.querySelectorAll("[data-ph-color]").forEach(inp => {
      inp.onchange = () => {
        const ph = phases.find(x => x.id === inp.dataset.phColor);
        if (!ph) return;
        ph.color = inp.value;
        store.upsertProjectPhase?.(proj, ph);
        store.save(true);
      };
    });
    body.querySelectorAll("[data-ph-up]").forEach(btn => {
      btn.onclick = () => {
        const i = Number(btn.dataset.phUp);
        if (i <= 0) return;
        [proj.phases[i - 1], proj.phases[i]] = [proj.phases[i], proj.phases[i - 1]];
        proj.phases.forEach((x, idx) => { x.order = idx; });
        store.save(true);
        render(body);
      };
    });
    body.querySelectorAll("[data-ph-dn]").forEach(btn => {
      btn.onclick = () => {
        const i = Number(btn.dataset.phDn);
        if (i >= proj.phases.length - 1) return;
        [proj.phases[i], proj.phases[i + 1]] = [proj.phases[i + 1], proj.phases[i]];
        proj.phases.forEach((x, idx) => { x.order = idx; });
        store.save(true);
        render(body);
      };
    });
    body.querySelectorAll("[data-ph-del]").forEach(btn => {
      btn.onclick = () => {
        const pid = btn.dataset.phDel;
        const fallback = phases.find(x => x.id !== pid)?.name || "Geral";
        store.deleteProjectPhase?.(proj, pid, fallback);
        render(body);
        ui.toast("Fase removida.");
      };
    });
    body.querySelector("#btnAddPhase").onclick = () => {
      const name = body.querySelector("#newPhaseNameInp").value.trim();
      const color = body.querySelector("#newPhaseColorInp").value || "#38bdf8";
      if (!name) return ui.toast("Informe o nome da fase.");
      store.upsertProjectPhase?.(proj, { name, color, order: phases.length });
      render(body);
      ui.toast(`Fase "${name}" adicionada!`);
    };
    body.querySelector("#btnClosePhases").onclick = () => { ui.closeModal(); renderShell(); };
  };

  ui.openModal("Gerenciar Fases do Projeto", "", render);
}

// ==================== TRASH MODAL (30 DAYS) ====================
function openTrashModalDialog() {
  const proj = store.getActiveProject();
  if (!proj) return ui.toast("Crie ou selecione um projeto primeiro.");
  const trash = Array.isArray(proj.trash) ? proj.trash : [];
  const kindLabels = { tasks: "Tarefa", crm: "Contato CRM", finance: "Financeiro", notes: "Anotação", files: "Arquivo/Link", calendar: "Calendário", tags: "Tag", "rich-templates": "Template" };

  ui.openModal(`Lixeira (Retenção 30 dias) — ${trash.length} item(ns)`, `
    <div class="info-banner">Itens excluídos ficam disponíveis por <strong>30 dias</strong> antes da limpeza automática.</div>
    <div class="trash-list">
      ${trash.length ? trash.map(tr => {
        const dt = tr.deletedAt ? new Date(tr.deletedAt).toLocaleString("pt-BR") : "";
        return `
          <div class="trash-item">
            <div style="min-width:0;flex:1;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span class="chip chip-blue">${esc(kindLabels[tr.kind] || tr.kind)}</span>
                <strong style="font-size:13px;">${esc(tr.label || tr.item?.title || tr.item?.name || tr.id)}</strong>
              </div>
              <div style="font-size:11px;color:var(--muted);margin-top:2px;">Excluído em ${esc(dt)}</div>
            </div>
            <div style="display:flex;gap:6px;">
              <button type="button" class="btn btn-sm btn-neon" data-tr-restore="${esc(tr.id)}">${svgIcon("undo", 13)} Restaurar</button>
              <button type="button" class="btn btn-sm btn-danger" data-tr-purge="${esc(tr.id)}" title="Excluir permanentemente">${svgIcon("trash", 13)}</button>
            </div>
          </div>
        `;
      }).join("") : `<div style="padding:28px;text-align:center;color:var(--muted);">A lixeira está vazia.</div>`}
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:8px;">
      ${trash.length ? `<button type="button" class="btn btn-sm btn-danger" id="btnPurgeAllTrash">${svgIcon("trash", 13)} Esvaziar Lixeira</button>` : `<span></span>`}
      <button type="button" class="btn btn-ghost btn-sm" id="btnCloseTrashModal">Fechar</button>
    </div>
  `, (body) => {
    body.querySelector("#btnCloseTrashModal").onclick = () => ui.closeModal();
    body.querySelectorAll("[data-tr-restore]").forEach(btn => {
      btn.onclick = () => {
        const res = store.restoreFromTrash?.(btn.dataset.trRestore);
        if (res?.ok) { ui.toast("Item restaurado com sucesso!"); openTrashModalDialog(); }
      };
    });
    body.querySelectorAll("[data-tr-purge]").forEach(btn => {
      btn.onclick = () => {
        store.purgeTrash?.(btn.dataset.trPurge);
        ui.toast("Item removido permanentemente.");
        openTrashModalDialog();
      };
    });
    const purgeAll = body.querySelector("#btnPurgeAllTrash");
    if (purgeAll) {
      purgeAll.onclick = () => {
        ui.confirmModal("Esvaziar Lixeira?", "Todos os itens na lixeira serão excluídos permanentemente.", () => {
          store.purgeTrash?.();
          ui.toast("Lixeira esvaziada.");
        });
      };
    }
  });
}

// ==================== KEYBOARD SHORTCUTS MODAL (?) ====================
const SHORTCUT_META = [
  { key: "commandPalette", label: "Paleta de Comandos & Busca Global" },
  { key: "undo",           label: "Desfazer última ação" },
  { key: "redo",           label: "Refazer ação" },
  { key: "newTask",        label: "Criar Nova Tarefa" },
  { key: "shortcutsHelp",  label: "Abrir Painel de Atalhos" },
  { key: "toggleDock",     label: "Alternar Dock do Overview" }
];

function formatComboFromEvent(e) {
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey && e.key.length > 1) parts.push("Shift");
  const k = e.key === " " ? "Space" : (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  if (!["Control", "Shift", "Alt", "Meta"].includes(e.key)) parts.push(k);
  return parts.join("+");
}

function openShortcutsModalDialog() {
  const shortcuts = { ...(DEFAULT_SHORTCUTS || {}), ...(store.state.settings.shortcuts || {}) };
  let listeningKey = null;

  const render = (body) => {
    body.innerHTML = `
      <div class="info-banner">Clique em qualquer atalho abaixo e pressione a nova combinação de teclas para personalizar.</div>
      <div class="shortcuts-grid">
        ${SHORTCUT_META.map(m => `
          <div class="shortcut-row">
            <span>${esc(m.label)}</span>
            <button type="button" class="kbd-chip" data-sc-bind="${esc(m.key)}" style="cursor:pointer;${listeningKey === m.key ? "border-color:var(--neon-cyan);color:var(--neon-cyan);" : ""}">
              ${listeningKey === m.key ? "Pressione tecla..." : esc(shortcuts[m.key] || "—")}
            </button>
          </div>
        `).join("")}
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:10px;">
        <button type="button" class="btn btn-sm btn-ghost" id="btnResetShortcuts">${svgIcon("refresh", 13)} Restaurar Padrões</button>
        <button type="button" class="btn btn-sm btn-neon" id="btnCloseShortcuts">Concluir</button>
      </div>
    `;
    body.querySelectorAll("[data-sc-bind]").forEach(btn => {
      btn.onclick = () => {
        listeningKey = btn.dataset.scBind;
        render(body);
        const onKey = (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          if (["Control", "Shift", "Alt", "Meta"].includes(ev.key)) return;
          const combo = ev.key === "?" ? "?" : formatComboFromEvent(ev);
          shortcuts[listeningKey] = combo;
          store.state.settings.shortcuts = { ...shortcuts };
          store.save(false, true);
          listeningKey = null;
          window.removeEventListener("keydown", onKey, true);
          render(body);
          ui.toast(`Atalho atualizado: ${combo}`);
        };
        window.addEventListener("keydown", onKey, true);
      };
    });
    body.querySelector("#btnResetShortcuts").onclick = () => {
      store.state.settings.shortcuts = { ...(DEFAULT_SHORTCUTS || {}) };
      Object.assign(shortcuts, store.state.settings.shortcuts);
      store.save(false, true);
      render(body);
      ui.toast("Atalhos restaurados para o padrão.");
    };
    body.querySelector("#btnCloseShortcuts").onclick = () => ui.closeModal();
  };

  ui.openModal("Atalhos de Teclado", "", render);
}

// ==================== GLOBAL KEYBOARD SHORTCUTS ====================
function isTypingElement(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

function bindGlobalShortcuts() {
  document.addEventListener("keydown", (e) => {
    const sc = { ...(DEFAULT_SHORTCUTS || {}), ...(store.state.settings.shortcuts || {}) };
    const combo = e.key === "?" ? "?" : formatComboFromEvent(e);
    const typing = isTypingElement(document.activeElement);

    if (e.altKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      ui.toggleZenMode();
      return;
    }
    if (combo === (sc.commandPalette || "Ctrl+K") || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k")) {
      e.preventDefault();
      openCommandPaletteModal();
      return;
    }
    if (typing) return;

    if (combo === (sc.undo || "Ctrl+Z")) {
      e.preventDefault();
      const res = store.undo?.();
      if (res?.ok) ui.toast(`Desfeito: ${res.label || "última ação"}`);
      return;
    }
    if (combo === (sc.redo || "Ctrl+Y") || ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "z")) {
      e.preventDefault();
      const res = store.redo?.();
      if (res?.ok) ui.toast(`Refeito: ${res.label || "ação"}`);
      return;
    }
    if (combo === (sc.shortcutsHelp || "?") && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      openShortcutsModalDialog();
      return;
    }
    if (combo === (sc.newTask || "Ctrl+Shift+N")) {
      e.preventDefault();
      openQuickAddModalDialog();
    }
  });
}

// ==================== SCHEDULED REMINDERS & AUTO-BACKUP ====================
function checkScheduledReminders() {
  const remCfg = store.state.settings.reminders;
  if (!remCfg || remCfg.enabled === false) return;
  const proj = store.getActiveProject();
  if (!proj) return;
  if (!Array.isArray(remCfg.firedIds)) remCfg.firedIds = [];
  const fired = new Set(remCfg.firedIds);
  const now = Date.now();
  const defaultLead = Number(remCfg.leadMinutes) || 30;
  let changed = false;

  const fire = (key, title, body, type, meta) => {
    if (fired.has(key)) return;
    fired.add(key);
    remCfg.firedIds.push(key);
    if (remCfg.firedIds.length > 300) remCfg.firedIds.splice(0, remCfg.firedIds.length - 300);
    changed = true;
    if (type === "task") notifyTask(title, body, null, meta);
    else notifyInfo(title, body);
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      try { new Notification(title, { body }); } catch (_) {}
    }
  };

  // Calendar events
  (proj.calendar || []).forEach(ev => {
    if (!ev?.date) return;
    const lead = Number(ev.reminderMinutes ?? 0) || defaultLead;
    if (lead <= 0) return;
    const tStr = (ev.time && /^\d{1,2}:\d{2}/.test(ev.time)) ? ev.time.slice(0, 5) : "09:00";
    const dt = new Date(`${ev.date}T${tStr}:00`);
    const diffMs = dt.getTime() - now;
    if (diffMs > -300000 && diffMs <= lead * 60000) {
      fire(`cal:${ev.id}:${ev.date}`, `Lembrete: ${ev.title}`, `${ev.date} às ${tStr} (${ev.category || "Calendário"})`, "info", { eventId: ev.id });
    }
  });

  // Tasks with explicit reminderMinutes
  (proj.tasks || []).forEach(t => {
    if (!t?.dueDate || t.done || !Number(t.reminderMinutes)) return;
    const dt = new Date(`${t.dueDate}T09:00:00`);
    const diffMs = dt.getTime() - now;
    if (diffMs > -300000 && diffMs <= Number(t.reminderMinutes) * 60000) {
      fire(`task:${t.id}:${t.dueDate}`, `Prazo próximo: ${t.id}`, `${t.title} (Prazo: ${t.dueDate})`, "task", { taskId: t.id });
    }
  });

  // CRM Follow-ups due today or overdue
  const todayStr = new Date().toISOString().slice(0, 10);
  (proj.crm || []).forEach(c => {
    if (!c?.nextFollowUp || !/^\d{4}-\d{2}-\d{2}/.test(c.nextFollowUp)) return;
    const fu = c.nextFollowUp.slice(0, 10);
    if (fu <= todayStr) {
      fire(
        `crm-fu:${c.id}:${fu}`,
        `Follow-up CRM: ${c.name}`,
        fu === todayStr ? `Follow-up agendado para hoje (${fu}).` : `Follow-up atrasado desde ${fu}.`,
        "info",
        { contactId: c.id }
      );
    }
  });

  if (changed) store.save(false, true);
}

async function checkAutoBackup() {
  const cfg = store.state.settings.autoBackup;
  if (!cfg || !cfg.enabled || !window.electronAPI?.saveAutoBackup) return;
  const intervalMs = Math.max(5, Number(cfg.intervalMinutes) || 30) * 60000;
  const last = cfg.lastBackupAt ? new Date(cfg.lastBackupAt).getTime() : 0;
  if (Date.now() - last < intervalMs) return;
  try {
    const jsonText = JSON.stringify(store.state, null, 2);
    const res = await window.electronAPI.saveAutoBackup(jsonText, Number(cfg.maxBackups) || 10);
    if (res?.ok) {
      cfg.lastBackupAt = new Date().toISOString();
      store.save(false, true);
    }
  } catch (err) {
    console.warn("[auto-backup]", err?.message || err);
  }
}

document.getElementById("btnQuickAddTop")?.addEventListener("click", () => openQuickAddModalDialog());
document.getElementById("btnZenModeTop")?.addEventListener("click", () => ui.toggleZenMode());
document.getElementById("btnOpenCmdPalette")?.addEventListener("click", () => openCommandPaletteModal());

// Register universal window openers so openWindowGroup() can reopen closed windows
if (typeof registerWindowOpener === "function") {
  registerWindowOpener("tasks", (itemId) => {
    const p = store.getActiveProject();
    const t = p?.tasks?.find(x => x.id === itemId || `task-${x.id}` === itemId);
    openTaskModal(t || null, ui);
  });
  registerWindowOpener("crm", (itemId) => {
    const p = store.getActiveProject();
    const c = p?.crm?.find(x => x.id === itemId || `crm-${x.id}` === itemId);
    openCrmModal(c || null, ui);
  });
  registerWindowOpener("calendar", (itemId) => {
    const p = store.getActiveProject();
    const ev = p?.calendar?.find(x => x.id === itemId || `cal-${x.id}` === itemId);
    openNewCalEventModal(ui, ev?.date || "", ev || null);
  });
  registerWindowOpener("files", (itemId) => {
    const p = store.getActiveProject();
    const f = p?.files?.find(x => x.id === itemId || `file-${x.id}` === itemId);
    openNewFileModal(ui, f || null);
  });
  registerWindowOpener("notes", (itemId) => {
    navigateTo("notes", null, { noteId: String(itemId || "").replace(/^note-/, "") });
  });
}
document.getElementById("btnOpenTrashTop")?.addEventListener("click", () => openTrashModalDialog());
document.getElementById("btnOpenShortcutsTop")?.addEventListener("click", () => openShortcutsModalDialog());
bindGlobalShortcuts();
setInterval(() => { checkScheduledReminders(); checkAutoBackup(); }, 60000);

async function bootstrap() {
  installGlobalErrorHandlers();
  setBootProgress(25, "Restaurando banco local (IndexedDB)...");
  await store.hydrateFromIndexedDB();

  setBootProgress(40, "Aplicando tema e preferências...");
  ui.applySettings();
  initMentionsEngine();
  initNotifications(ui);
  setTimeout(() => { checkScheduledReminders(); checkAutoBackup(); }, 4000);

  document.getElementById("btnPwaInstallTop")?.addEventListener("click", () => {
    void pwaManager.promptInstall();
  });

  window.addEventListener("navigate:settings", (e) => {
    const tab = e.detail?.tab || "versoes";
    navigateTo("settings", null, { settingsTab: tab });
  });

  if (window.electronAPI?.getInfo) {
    setBootProgress(68, "Conectando motor Electron & API Local...");
    try {
      appInfo = await window.electronAPI.getInfo();
    } catch (err) {
      console.warn("[bootstrap] getInfo indisponível:", err?.message || err);
    }
  }

  const autoUpdater = createAutoUpdateManager({
    store,
    ui,
    electronAPI: window.electronAPI,
    getAppInfo: () => appInfo,
    onStateChange: (st) => {
      updaterState = { ...updaterState, ...st };
      if (store.state.activeModule === "settings") {
        renderShell();
      }
    }
  });
  window.autoUpdater = autoUpdater;

  if (window.electronAPI?.onAgentRequest) {
    window.electronAPI.onAgentRequest(({ reqId, action, payload }) => {
      const result = executeAgentAction(action, payload);
      window.electronAPI.sendAgentResponse(reqId, result);
    });
  }

  autoUpdater.setupAutoCheckOnStart();
  store.initMetrics();

  initMobileShell(ui);
  initContextMenu(ui);

  setBootProgress(90, "Renderizando workspace...");
  renderShell();
  finishBootSplash();

  // Inicializa PWA (Service Worker + instalação + indicador offline/fila)
  pwaManager.init({
    ui,
    onReconnect: () => cloudSync.flushOfflineQueue?.()
  });

  // Acesso pelo navegador (túnel/mobile): sessão por cookie + mesmo WS da sala.
  if (!window.electronAPI && typeof window !== "undefined") {
    try {
      const params = new URLSearchParams(window.location.search || "");
      const extRoom = (params.get("room") || "sala-producao").trim();
      const session = await fetchSession();
      const boot = window.__STAGEOS_BOOT__ || null;
      // /join entrega a senha no fragmento (não vai ao servidor); some da barra depois de usar.
      const hashPwd = new URLSearchParams(String(window.location.hash || "").replace(/^#/, "")).get("pwd") || "";
      if (session?.authenticated) {
        const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
        const wsUrl = `${wsProto}//${window.location.host}/ws`;
        const res = await collab.connectToRoom({
          url: wsUrl,
          room: boot?.room || session.room || extRoom,
          password: boot?.password || hashPwd || "",
          token: boot?.wsToken || "",
          isHost: false
        });
        if (hashPwd) {
          try { history.replaceState(null, "", window.location.pathname + window.location.search); } catch (_) {}
        }
        if (res?.ok) {
          applyRoomState(res.state);
          store.save(false, false);
          ui.toast(`Conectado ao STAGE//OS (${res.room || extRoom})!`);
        } else {
          ui.toast(res?.reason || "Falha ao conectar ao túnel externo.");
        }
      } else if (!session?.offline) {
        openBrowserLogin(ui);
      }
    } catch (err) {
      console.warn("[external-browser-connect]", err?.message || err);
    }
  }

  // Inicializa Firebase Auth (Google) + Firestore Persistence por usuário
  cloudSync.init({ ui, renderShell });
}

// ==================== v1.6 ROOM STATE ====================
function mergeProjectsFromPeer(localProjects, incoming, selfId) {
  const locals = Array.isArray(localProjects) ? localProjects : [];
  const merged = (incoming || []).map(inProj => {
    const local = locals.find(p => p.id === inProj.id);
    if (!local) return inProj;
    const result = { ...local, ...inProj };
    const localTeam = local.team || { members: [], roles: {}, activities: [], board: local.team?.board };
    const inTeam = inProj.team || {};
    const members = (localTeam.members || []).map(m => ({ ...m }));
    (inTeam.members || []).forEach(m => {
      const match = members.find(x =>
        (m.userId && x.userId === m.userId) ||
        (!m.userId && (x.id === m.id || x.name === m.name))
      );
      if (!match) {
        members.push({ ...m, role: m.role === "admin" ? "member" : (m.role || "member"), isLocalOwner: false });
        return;
      }
      const keep = {
        role: match.role,
        isLocalOwner: match.isLocalOwner,
        permOverrides: match.permOverrides,
        userId: match.userId || m.userId
      };
      Object.assign(match, m, keep);
    });
    const me = members.find(x => (x.userId && x.userId === selfId) || x.isLocalOwner);
    if (me) {
      me.userId = selfId;
      me.isLocalOwner = true;
      me.role = "admin";
    }
    result.team = { ...localTeam, ...inTeam, members, roles: localTeam.roles || inTeam.roles };
    result.hostId = local.hostId || selfId;
    result.rev = Math.max(Number(local.rev) || 0, Number(inProj.rev) || 0) + 1;
    return result;
  });
  const missing = locals.filter(p => !(incoming || []).some(i => i.id === p.id));
  return merged.concat(missing);
}

function applyRoomState(state) {
  const projects = state?.projects;
  if (!Array.isArray(projects) || !projects.length) return;
  store.state.projects = projects;
  store.state.activeProjectId = state?.activeProjectId || projects[0]?.id || null;
  if (!MODULE_CATALOG.some(m => m.id === store.state.activeModule)) store.state.activeModule = "overview";
}

function connectWithLink(link, { password = "", name = "" } = {}) {
  const parsed = parseJoinLink(link);
  if (!parsed.ok) return parsed;
  return parsed;
}

ui.openJoinRoomModal = function openJoinRoomModalV16() {
  const sess = store.session;
  const rooms = getSavedRooms();
  ui.openModal("Entrar em Sala", `
    <div class="info-banner">
      <strong>Um único campo:</strong> cole o link que o Host copiou (endereço + token + sala). A senha é opcional.
    </div>
    <div class="field">
      <label>Link de acesso</label>
      <input type="text" id="jrLink" class="mono" placeholder="stageos://join?ws=ws://192.168.0.10:8787&room=sala&token=..." autocomplete="off">
      <div style="font-size:11px;color:var(--muted);margin-top:4px;">Aceita link stageos://, link https do túnel, ws://…;room=…;token=… ou JSON.</div>
    </div>
    <div class="grid-2">
      <div class="field"><label>Senha (se o Host definiu)</label><input type="password" id="jrPass" value="" placeholder="Opcional"></div>
      <div class="field"><label>Seu nome na sala</label><input type="text" id="jrName" value="${esc(sess.name)}"></div>
    </div>
    ${rooms.length ? `
      <div class="section-micro"><span>SALAS SALVAS — 1 CLIQUE</span></div>
      <div style="display:flex;flex-direction:column;gap:5px;margin-bottom:10px;">
        ${rooms.slice(0, 6).map(r => `
          <button type="button" class="btn btn-sm" data-room="${esc(r.id)}" style="justify-content:space-between;display:flex;gap:8px;">
            <span style="display:inline-flex;align-items:center;gap:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${svgIcon("radio", 12)} ${esc(r.name || r.room)}</span>
            <span class="mono" style="font-size:10.5px;color:var(--muted);">${esc(r.ws.replace(/^wss?:\/\//, ""))}</span>
          </button>
        `).join("")}
      </div>
    ` : ""}
    <div id="jrErr" style="color:var(--danger);font-size:12.5px;display:none;"></div>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap;">
      <button type="button" class="btn btn-ghost btn-sm" id="jrAccount">${svgIcon("user", 12)} ${hasAccount() ? esc(identityLabel()) : "Criar conta / Entrar"}</button>
      <div style="display:flex;gap:8px;">
        <button class="btn btn-ghost" id="jrCancel">Cancelar</button>
        <button class="btn btn-neon" id="jrConnect">${svgIcon("zap", 13)} Conectar & Sincronizar</button>
      </div>
    </div>
  `, (body) => {
    const linkInput = body.querySelector("#jrLink");
    const errBox = body.querySelector("#jrErr");
    const connectBtn = body.querySelector("#jrConnect");
    body.querySelector("#jrCancel").onclick = () => ui.closeModal();
    body.querySelector("#jrAccount").onclick = () => openAccountModal(ui, { allowSkip: true });

    body.querySelectorAll("[data-room]").forEach(btn => {
      btn.onclick = () => {
        const r = rooms.find(x => x.id === btn.dataset.room);
        if (!r) return;
        linkInput.value = buildJoinLink({ ws: r.ws, room: r.room, token: r.token, password: r.password, hostId: r.hostId });
        body.querySelector("#jrPass").value = "";
        linkInput.focus();
      };
    });

    const showError = (msg) => {
      errBox.textContent = `✕ ${msg}`;
      errBox.style.display = "block";
    };

    connectBtn.onclick = async () => {
      const parsed = parseJoinLink(linkInput.value);
      if (!parsed.ok) return showError(parsed.reason);
      const typedPass = body.querySelector("#jrPass").value;
      const password = typedPass || parsed.password || "";
      const name = body.querySelector("#jrName").value.trim() || sess.name;
      errBox.style.display = "none";
      connectBtn.disabled = true;
      connectBtn.textContent = "Conectando...";

      sess.name = name;
      store.state.user.name = name;
      if (hasAccount()) store.updateAccountProfile({ name });
      store.state.settings.collabUrl = parsed.ws;
      store.state.settings.collabRoom = parsed.room;

      const res = await collab.connectToRoom({
        url: parsed.ws,
        room: parsed.room,
        password,
        token: parsed.token,
        isHost: false
      });
      connectBtn.disabled = false;
      connectBtn.textContent = "Conectar & Sincronizar";

      if (!res.ok) return showError(res.reason);

      if (res.state?.projects) {
        applyRoomState(res.state);
      }
      saveRoomFromLink(parsed, { name: parsed.name || parsed.room });
      store.save(false, false);
      ui.closeModal();
      ui.playRoomEntryAnimation({
        room: res.room,
        userName: name,
        projectCount: res.state?.projects?.length || store.state.projects.length,
        isHost: false
      });
      if (!hasAccount()) {
        setTimeout(() => openAccountModal(ui, { reason: "Sua conta guarda este trabalho para você voltar depois." }), 900);
      }
    };

    linkInput.focus();
  });
};

bootstrap();
