/**
 * Overview Dashboard Module
 * Modular grid with visible Customize Dock toggle, column density switcher,
 * drag-and-drop card reordering, and leak-free keyboard shortcut (Ctrl+Shift+D).
 */
import { store } from "../store.js";
import { esc, fmtBRL, parseLocalDate } from "../utils/helpers.js";
import { svgIcon } from "../utils/icons.js";
import { moduleLifecycle } from "../utils/lifecycle.js";
import {
  getVisibleCards,
  createCardElement,
  createDockMenu,
  toggleDock,
  resetOverviewLayout
} from "./overview-cards.js";

let lastRoot = null;
let lastUi = null;

function bindOverviewShortcut() {
  moduleLifecycle.on(document, "keydown", (e) => {
    if (store.state.activeModule !== "overview") return;
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "d") {
      e.preventDefault();
      toggleDock();
    }
  });
}

export function renderOverview(root, ui) {
  lastRoot = root;
  lastUi = ui;
  bindOverviewShortcut();

  const proj = store.getActiveProject();
  if (!proj) return;

  if (!store.state.overviewLayout) {
    store.state.overviewLayout = { columns: 2, cardOrder: [], visibleCards: [], dockOpen: false };
  }
  const cols = Number(store.state.overviewLayout.columns) || 2;
  const visibleCards = getVisibleCards();

  const refresh = () => {
    if (lastRoot && store.state.activeModule === "overview") {
      renderOverview(lastRoot, lastUi);
    }
  };

  root.innerHTML = "";

  // Top toolbar with column switcher + visible dock toggle + reset
  const toolbar = document.createElement("div");
  toolbar.className = "overview-toolbar";
  toolbar.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
      <span class="chip chip-cyan">${esc(proj.type || "Evento")}</span>
      ${proj.date ? `<span class="chip">${esc(proj.date)}</span>` : ""}
      ${proj.city ? `<span class="chip">${esc(proj.city)}</span>` : ""}
    </div>
    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
      <div class="toolbar-group" style="gap:4px;">
        <button type="button" class="btn btn-sm ${cols === 1 ? "btn-neon" : "btn-ghost"}" data-ov-cols="1" title="1 coluna">1 Col</button>
        <button type="button" class="btn btn-sm ${cols === 2 ? "btn-neon" : "btn-ghost"}" data-ov-cols="2" title="2 colunas">2 Cols</button>
        <button type="button" class="btn btn-sm ${cols === 3 ? "btn-neon" : "btn-ghost"}" data-ov-cols="3" title="3 colunas">3 Cols</button>
      </div>
      <button type="button" class="btn btn-sm" id="btnOpenPortfolio" title="Comparar todos os projetos do portfólio">${svgIcon("grid", 14)} Portfólio (${(store.state.projects || []).length})</button>
      <button type="button" class="btn btn-sm btn-neon" id="btnExecPresent" title="Modo Apresentação (Resumo Executivo Full-Screen)">${svgIcon("eye", 14)} Apresentação</button>
      <button type="button" class="btn btn-sm" id="btnExportOvPdf" title="Exportar resumo executivo em PDF">${svgIcon("download", 14)} Exportar PDF</button>
      <button type="button" class="btn btn-sm" id="btnToggleOvDock" title="Mostrar ou ocultar barra de cards (Ctrl+Shift+D)">${svgIcon("sliders", 14)} Personalizar Cards</button>
      <button type="button" class="btn btn-sm btn-ghost" id="btnResetOvLayout" title="Restaurar layout padrão">${svgIcon("refresh", 14)} Resetar</button>
    </div>
  `;
  root.appendChild(toolbar);

  const exportOverviewPdf = () => {
    const tasks = proj.tasks || [];
    const done = tasks.filter(t => t.done || t.status === "done").length;
    const pct = tasks.length ? Math.round((done / tasks.length) * 100) : 0;
    const critical = tasks.filter(t => t.priority === "Crítica" && !t.done);
    const ledger = proj.finance?.ledger || [];
    let rev = 0, exp = 0;
    ledger.forEach(x => { if (!x.valid) return; const v = Number(x.amount || 0) * (x.splitEvent ?? 1); if (v > 0) rev += v; else exp += v; });
    const net = rev + exp;
    const html = `
      <h1>${esc(proj.name)} — Relatório Executivo</h1>
      <p class="meta">${esc(proj.type || "Evento")} • Data: ${esc(proj.date || "—")} • Local: ${esc(proj.city || "—")} • Gerado em ${new Date().toLocaleString("pt-BR")}</p>
      <div class="kpi-row">
        <div class="kpi-box"><div class="lbl">Progresso</div><div class="val">${pct}% (${done}/${tasks.length})</div></div>
        <div class="kpi-box"><div class="lbl">Entradas</div><div class="val pos">${esc(fmtBRL(rev))}</div></div>
        <div class="kpi-box"><div class="lbl">Saídas</div><div class="val neg">${esc(fmtBRL(exp))}</div></div>
        <div class="kpi-box"><div class="lbl">Saldo Líquido</div><div class="val ${net >= 0 ? "pos" : "neg"}">${esc(fmtBRL(net))}</div></div>
      </div>
      <h2>Tarefas Críticas Pendentes (${critical.length})</h2>
      <table><thead><tr><th>ID</th><th>Título</th><th>Responsável</th><th>Prazo</th></tr></thead><tbody>
        ${critical.slice(0, 20).map(t => `<tr><td>${esc(t.id)}</td><td>${esc(t.title)}</td><td>${esc((t.owners || []).join(", ") || t.owner || "—")}</td><td>${esc(t.due || "—")}</td></tr>`).join("") || `<tr><td colspan="4">Nenhuma pendência crítica.</td></tr>`}
      </tbody></table>
      <h2>Próximos Marcos (${(proj.calendar || []).length})</h2>
      <table><thead><tr><th>Data</th><th>Hora</th><th>Categoria</th><th>Título</th></tr></thead><tbody>
        ${(proj.calendar || []).slice(0, 15).map(e => `<tr><td>${esc(e.date)}</td><td>${esc(e.time || "—")}</td><td>${esc(e.category || "Evento")}</td><td>${esc(e.title)}</td></tr>`).join("") || `<tr><td colspan="4">Nenhum marco cadastrado.</td></tr>`}
      </tbody></table>
      <h2>Resumo CRM & Equipe</h2>
      <p>Contatos cadastrados: <strong>${(proj.crm || []).length}</strong> • Anotações/Atas: <strong>${(proj.notes || []).length}</strong> • Arquivos/Links: <strong>${(proj.files || []).length}</strong></p>
    `;
    ui?.exportReportPdf?.(`Relatorio_${proj.name}`, html);
  };

  const openExecutivePresentation = () => {
    document.getElementById("execPresentOverlay")?.remove();
    const tasks = proj.tasks || [];
    const done = tasks.filter(t => t.done || t.status === "done").length;
    const pct = tasks.length ? Math.round((done / tasks.length) * 100) : 0;
    const critical = tasks.filter(t => t.priority === "Crítica" && !t.done);
    const ledger = proj.finance?.ledger || [];
    let rev = 0, exp = 0;
    ledger.forEach(x => { if (!x.valid) return; const v = Number(x.amount || 0) * (x.splitEvent ?? 1); if (v > 0) rev += v; else exp += v; });
    const net = rev + exp;
    const margin = rev > 0 ? Math.round((net / rev) * 100) : 0;
    const lots = proj.finance?.lots || [];
    const totalTickets = lots.reduce((s, l) => s + Number(l.sold || 0), 0);
    const grossTickets = lots.reduce((s, l) => s + (Number(l.sold || 0) * Number(l.price || 0)), 0);
    const avgTicket = totalTickets > 0 ? grossTickets / totalTickets : 0;
    const upcoming = [...(proj.calendar || [])].sort((a, b) => String(a.date || "").localeCompare(String(b.date || ""))).slice(0, 8);
    const healthColor = pct >= 75 ? "var(--pos)" : pct >= 40 ? "var(--warn)" : "var(--neg)";

    const ov = document.createElement("div");
    ov.id = "execPresentOverlay";
    ov.className = "exec-present-overlay";
    ov.setAttribute("role", "dialog");
    ov.setAttribute("aria-modal", "true");
    ov.innerHTML = `
      <div class="exec-present-shell">
        <div class="exec-present-head">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
              <span class="chip chip-cyan">${esc(proj.type || "Evento")}</span>
              ${proj.date ? `<span class="chip">${svgIcon("calendar", 11)} ${esc(proj.date)}</span>` : ""}
              ${proj.city ? `<span class="chip">${svgIcon("map-pin", 11)} ${esc(proj.city)}</span>` : ""}
            </div>
            <h1>${esc(proj.name)}</h1>
          </div>
          <div style="display:flex;gap:8px;align-items:center;">
            <button type="button" class="btn btn-sm btn-neon" id="epExportPdf">${svgIcon("download", 14)} Exportar PDF</button>
            <button type="button" class="btn btn-sm btn-ghost" id="epClose">${svgIcon("close", 14)} Fechar (Esc)</button>
          </div>
        </div>

        <div class="kpi-grid">
          <div class="kpi"><div class="kpi-label">Saúde & Progresso</div><div class="kpi-val" style="color:${healthColor};">${pct}%</div><div class="kpi-sub">${done} de ${tasks.length} tarefas concluídas</div></div>
          <div class="kpi"><div class="kpi-label">Entradas</div><div class="kpi-val c-pos">${esc(fmtBRL(rev))}</div><div class="kpi-sub">Receita confirmada</div></div>
          <div class="kpi"><div class="kpi-label">Saídas</div><div class="kpi-val c-neg">${esc(fmtBRL(exp))}</div><div class="kpi-sub">Despesas confirmadas</div></div>
          <div class="kpi"><div class="kpi-label">Saldo Líquido</div><div class="kpi-val ${net >= 0 ? "c-pos" : "c-neg"}">${esc(fmtBRL(net))}</div><div class="kpi-sub">Margem: ${margin}%</div></div>
        </div>

        <div class="exec-present-grid">
          <div class="exec-present-card">
            <h2>${svgIcon("ticket", 16)} Bilheteria & Ocupação de Lotes</h2>
            <div style="display:flex;gap:14px;flex-wrap:wrap;margin-bottom:12px;font-size:12.5px;">
              <span>Ingressos vendidos: <strong class="mono">${totalTickets}</strong></span>
              <span>Bruto bilheteria: <strong class="mono c-pos">${esc(fmtBRL(grossTickets))}</strong></span>
              <span>Ticket médio: <strong class="mono">${esc(fmtBRL(avgTicket))}</strong></span>
            </div>
            ${lots.length ? lots.map(l => {
              const sold = Number(l.sold || 0);
              const cap = Number(l.capacity || l.qty || Math.max(sold, 100));
              const occ = Math.min(100, Math.round((sold / Math.max(1, cap)) * 100));
              return `
                <div class="bar-chart-row">
                  <div class="bar-chart-head">
                    <strong>${esc(l.title || l.name || "Lote")}</strong>
                    <span class="mono">${sold}${l.capacity ? `/${cap} (${occ}%)` : " un."} • <span class="c-pos">${esc(fmtBRL(sold * Number(l.price || 0)))}</span></span>
                  </div>
                  <div class="bar-chart-track"><div class="bar-chart-fill" style="width:${occ}%;"></div></div>
                </div>
              `;
            }).join("") : `<div style="color:var(--muted);font-size:12.5px;">Nenhum lote de ingressos cadastrado ainda.</div>`}
          </div>

          <div class="exec-present-card">
            <h2>${svgIcon("alert", 16)} Tarefas Críticas Pendentes (${critical.length})</h2>
            ${critical.length ? critical.slice(0, 7).map(t => `
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px 9px;border:1px solid var(--border);border-radius:8px;margin-bottom:6px;font-size:12.5px;">
                <div style="min-width:0;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                  <span class="mono" style="color:var(--muted);margin-right:6px;">${esc(t.id)}</span>
                  <strong>${esc(t.title)}</strong>
                </div>
                <span class="chip chip-danger">${esc(t.due || "Urgente")}</span>
              </div>
            `).join("") : `<div class="c-pos" style="font-size:13px;font-weight:600;">Nenhuma tarefa crítica pendente!</div>`}
          </div>

          <div class="exec-present-card" style="grid-column:1 / -1;">
            <h2>${svgIcon("calendar", 16)} Próximos Marcos do Calendário (${upcoming.length})</h2>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px;">
              ${upcoming.length ? upcoming.map(e => `
                <div style="padding:9px 11px;border:1px solid var(--border);border-radius:9px;background:rgba(255,255,255,0.025);">
                  <div style="display:flex;justify-content:space-between;gap:6px;margin-bottom:4px;">
                    <span class="chip chip-cyan">${esc(e.date)} ${esc(e.time || "")}</span>
                    <span class="chip">${esc(e.category || "Evento")}</span>
                  </div>
                  <strong style="font-size:13px;">${esc(e.title)}</strong>
                </div>
              `).join("") : `<div style="color:var(--muted);font-size:12.5px;">Nenhum marco cadastrado no calendário.</div>`}
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(ov);

    const close = () => {
      ov.remove();
      document.removeEventListener("keydown", onEsc);
    };
    const onEsc = (ev) => { if (ev.key === "Escape") close(); };
    moduleLifecycle.on(document, "keydown", onEsc);
    moduleLifecycle.addCleanup(() => { if (ov.isConnected) ov.remove(); });
    ov.querySelector("#epClose").onclick = close;
    ov.querySelector("#epExportPdf").onclick = exportOverviewPdf;
  };

  toolbar.querySelectorAll("[data-ov-cols]").forEach(btn => {
    btn.onclick = () => {
      store.state.overviewLayout.columns = Number(btn.dataset.ovCols) || 2;
      store.save(false, true);
      refresh();
    };
  });
  const openPortfolioModal = () => {
    const projects = store.state.projects || [];
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    ui?.openModal(`Portfólio — Todos os Projetos (${projects.length})`, `
      <div class="portfolio-grid">
        ${projects.map(p => {
          const isActive = p.id === proj.id;
          const pTasks = p.tasks || [];
          const pDone = pTasks.filter(t => t.done || t.status === "done").length;
          const pPct = pTasks.length ? Math.round((pDone / pTasks.length) * 100) : 0;
          const pLedger = (p.finance?.ledger || []).filter(l => l.valid !== false);
          const pBal = pLedger.reduce((acc, l) => acc + Number(l.amount || 0) * (l.splitEvent ?? 1), 0);
          let dLabel = "Sem data";
          if (p.date) {
            const dt = parseLocalDate ? parseLocalDate(p.date) : new Date(`${p.date}T00:00:00`);
            if (dt && !Number.isNaN(dt.getTime())) {
              const diffDays = Math.round((dt.getTime() - today.getTime()) / 86400000);
              dLabel = diffDays > 0 ? `D-${diffDays}` : diffDays === 0 ? "D-DAY" : `D+${Math.abs(diffDays)}`;
            }
          }
          return `
            <button type="button" class="portfolio-card ${isActive ? "active" : ""}" data-pf-switch="${esc(p.id)}">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                <span class="chip chip-blue">${esc(p.type || "Evento")}</span>
                <span class="countdown-pill">${esc(dLabel)}</span>
              </div>
              <strong style="font-size:14.5px;color:var(--text);">${esc(p.name)}</strong>
              <div style="font-size:11px;color:var(--muted);">${esc(p.date || "—")}${p.city ? ` • ${esc(p.city)}` : ""}</div>
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;margin-top:4px;">
                <span>Saúde: <strong class="mono c-cyan">${pPct}%</strong> (${pDone}/${pTasks.length})</span>
                <strong class="mono ${pBal >= 0 ? "c-pos" : "c-neg"}">${esc(fmtBRL(pBal))}</strong>
              </div>
              <div class="bar-chart-track"><div class="bar-chart-fill" style="width:${pPct}%;"></div></div>
              ${isActive ? `<span class="chip chip-cyan" style="align-self:flex-start;">Projeto Ativo</span>` : `<span style="font-size:11px;color:var(--neon-cyan);">Clique para abrir →</span>`}
            </button>
          `;
        }).join("") || `<div style="color:var(--muted);">Nenhum projeto cadastrado.</div>`}
      </div>
    `, (body) => {
      body.querySelectorAll("[data-pf-switch]").forEach(btn => {
        btn.onclick = () => {
          const targetId = btn.dataset.pfSwitch;
          if (targetId && targetId !== store.state.activeProjectId) {
            store.state.activeProjectId = targetId;
            store.save(false);
            ui.toast("Projeto alternado!");
          }
          ui.closeModal();
        };
      });
    });
  };

  toolbar.querySelector("#btnOpenPortfolio").onclick = openPortfolioModal;
  toolbar.querySelector("#btnExecPresent").onclick = openExecutivePresentation;
  toolbar.querySelector("#btnExportOvPdf").onclick = exportOverviewPdf;
  toolbar.querySelector("#btnToggleOvDock").onclick = () => toggleDock();
  toolbar.querySelector("#btnResetOvLayout").onclick = () => {
    ui?.confirmModal("Restaurar Painel Overview?", "Os cards voltarão à ordem, cores e tamanhos padrão.", () => {
      resetOverviewLayout(refresh);
      ui.toast("Painel Overview restaurado!");
    });
  };

  // Modular grid
  const gridContainer = document.createElement("div");
  gridContainer.className = `overview-grid${cols === 1 ? " cols-1" : cols === 3 ? " cols-3" : ""}`;
  gridContainer.id = "overviewGrid";

  if (visibleCards.length === 0) {
    gridContainer.innerHTML = `
      <div class="card" style="grid-column:1 / -1;text-align:center;padding:28px;">
        <p style="color:var(--muted);margin:0 0 12px;">Todos os cards do Overview estão ocultos.</p>
        <button type="button" class="btn btn-neon btn-sm" id="btnOpenDockEmpty">${svgIcon("sliders", 14)} Escolher Cards</button>
      </div>
    `;
    gridContainer.querySelector("#btnOpenDockEmpty").onclick = () => toggleDock();
  } else {
    visibleCards.forEach(cardId => {
      const cardEl = createCardElement(cardId, { ui, onRefresh: refresh });
      gridContainer.appendChild(cardEl);
    });
  }

  root.appendChild(gridContainer);

  // Bottom dock menu
  const dock = createDockMenu({ ui, onRefresh: refresh });
  root.appendChild(dock);

  window.overviewModule = { render: refresh, toggleDock };
}
