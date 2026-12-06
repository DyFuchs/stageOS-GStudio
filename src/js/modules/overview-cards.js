/**
 * Overview Modular Cards Engine
 * - 8 modular cards: Saúde, Financeiro, Tarefas, Calendário, Equipe, Menções, Tags, Throughput (SVG offline)
 * - Drag & drop reordering (respects pinned cards)
 * - Vertical resize handle + 1/2 column span toggle
 * - Per-card view modes, Pin, Configure modal (ui.openModal), and Hide/Show via Bottom Dock
 * - Strict .c-pos / .c-neg financial colors and local-timezone date parsing
 */
import { store } from "../store.js";
import { esc, fmtBRL, parseLocalDate, todayLocalYMD } from "../utils/helpers.js";
import { svgIcon, hasIcon } from "../utils/icons.js";
import { collectAllTags } from "./tags.js";
import { openTaskModal } from "./tasks.js";

function renderCardIconHtml(iconOrName, cardId, size = 15) {
  if (hasIcon(iconOrName)) return svgIcon(iconOrName, size);
  const def = CARD_TYPES[cardId];
  if (def && hasIcon(def.icon)) return svgIcon(def.icon, size);
  return svgIcon("sparkles", size);
}

export const CARD_TYPES = {
  saude: {
    id: "saude",
    title: "Saúde & Progresso",
    icon: "heart-pulse",
    color: "#00f0b5",
    viewModes: [
      { id: "ring", label: "Anel + KPIs" },
      { id: "bars", label: "Barras Detalhadas" }
    ],
    render: renderSaudeCard
  },
  financeiro: {
    id: "financeiro",
    title: "Financeiro",
    icon: "finance",
    color: "#22c55e",
    viewModes: [
      { id: "summary", label: "Resumo & Caixa" },
      { id: "lots", label: "Lotes & Bilheteria" }
    ],
    render: renderFinanceiroCard
  },
  tarefas: {
    id: "tarefas",
    title: "Tarefas",
    icon: "tasks",
    color: "#f59e0b",
    viewModes: [
      { id: "list", label: "Próximas" },
      { id: "urgent", label: "Prioritárias" }
    ],
    render: renderTarefasCard
  },
  calendario: {
    id: "calendario",
    title: "Calendário",
    icon: "calendar",
    color: "#38bdf8",
    viewModes: [
      { id: "agenda", label: "Agenda" },
      { id: "compact", label: "Compacto" }
    ],
    render: renderCalendarioCard
  },
  equipe: {
    id: "equipe",
    title: "Equipe",
    icon: "team",
    color: "#a855f7",
    viewModes: [
      { id: "feed", label: "Feed Geral" },
      { id: "chats", label: "Canais" }
    ],
    render: renderEquipeCard
  },
  mencoes: {
    id: "mencoes",
    title: "Menções Recentes",
    icon: "at",
    color: "#ff2a85",
    viewModes: [
      { id: "list", label: "Detalhado" },
      { id: "compact", label: "Compacto" }
    ],
    render: renderMencoesCard
  },
  tags: {
    id: "tags",
    title: "Tags do Projeto",
    icon: "tags",
    color: "#a855f7",
    viewModes: [
      { id: "cloud", label: "Nuvem" },
      { id: "list", label: "Ranking" }
    ],
    render: renderTagsCard
  },
  throughput: {
    id: "throughput",
    title: "Throughput Semanal",
    icon: "trending-up",
    color: "#38bdf8",
    viewModes: [
      { id: "chart", label: "Gráfico SVG" },
      { id: "table", label: "Tabela" }
    ],
    render: renderThroughputCard
  }
};

let dragSourceId = null;

function ensureLayoutState() {
  if (!store.state.overviewLayout) {
    store.state.overviewLayout = {
      columns: 2,
      cardOrder: Object.keys(CARD_TYPES),
      visibleCards: ["saude", "financeiro", "tarefas", "calendario", "equipe", "throughput"],
      dockOpen: false
    };
  }
  const lay = store.state.overviewLayout;
  if (!Array.isArray(lay.cardOrder)) lay.cardOrder = Object.keys(CARD_TYPES);
  if (!Array.isArray(lay.visibleCards)) lay.visibleCards = Object.keys(CARD_TYPES);
  for (const id of Object.keys(CARD_TYPES)) {
    if (!lay.cardOrder.includes(id)) lay.cardOrder.push(id);
  }
  if (!store.state.cardsConfig) store.state.cardsConfig = {};
  return lay;
}

export function getVisibleCards() {
  const lay = ensureLayoutState();
  const visibleSet = new Set(lay.visibleCards.filter(id => CARD_TYPES[id]));
  return lay.cardOrder.filter(id => visibleSet.has(id));
}

export function getCardConfig(cardId) {
  ensureLayoutState();
  const def = CARD_TYPES[cardId] || { id: cardId, title: cardId, icon: "◆", color: "#00f0b5", viewModes: [{ id: "default", label: "Padrão" }] };
  if (!store.state.cardsConfig[cardId]) {
    store.state.cardsConfig[cardId] = {
      title: def.title,
      icon: def.icon,
      color: def.color,
      pinned: false,
      viewMode: def.viewModes[0].id,
      span: 1,
      height: null
    };
  }
  const cfg = store.state.cardsConfig[cardId];
  return {
    title: cfg.title || def.title,
    icon: cfg.icon || def.icon,
    color: cfg.color || def.color,
    pinned: Boolean(cfg.pinned),
    viewMode: cfg.viewMode || def.viewModes[0].id,
    span: cfg.span === 2 ? 2 : 1,
    height: cfg.height || null
  };
}

export function resetOverviewLayout(onRefresh) {
  store.state.overviewLayout = {
    columns: 2,
    cardOrder: Object.keys(CARD_TYPES),
    visibleCards: ["saude", "financeiro", "tarefas", "calendario", "equipe", "throughput"],
    dockOpen: false
  };
  store.state.cardsConfig = {};
  Object.keys(CARD_TYPES).forEach(id => getCardConfig(id));
  store.save(false, true);
  if (typeof onRefresh === "function") onRefresh();
}

export function createCardElement(cardId, { ui, onRefresh }) {
  const cardType = CARD_TYPES[cardId];
  const config = getCardConfig(cardId);

  const card = document.createElement("div");
  card.className = `overview-card${config.pinned ? " pinned" : ""}${config.span === 2 ? " span-2" : ""}`;
  card.dataset.cardId = cardId;
  card.dataset.collabId = `overview-card-${cardId}`;
  card.style.setProperty("--card-accent", config.color);
  if (config.height) card.style.height = `${config.height}px`;
  card.draggable = !config.pinned;

  // Header
  const header = document.createElement("div");
  header.className = "overview-card-header";
  header.title = config.pinned ? "Card fixado (desafixe para arrastar)" : "Arraste para reordenar";

  const titleWrap = document.createElement("div");
  titleWrap.className = "overview-card-title-wrap";
  titleWrap.innerHTML = `
    <span class="overview-card-icon">${renderCardIconHtml(config.icon, cardId, 16)}</span>
    <h3 class="overview-card-title">${esc(config.title)}</h3>
  `;
  header.appendChild(titleWrap);

  const actions = document.createElement("div");
  actions.className = "overview-card-actions";

  // View mode toggle
  if (cardType.viewModes && cardType.viewModes.length > 1) {
    const modeIdx = Math.max(0, cardType.viewModes.findIndex(m => m.id === config.viewMode));
    const nextMode = cardType.viewModes[(modeIdx + 1) % cardType.viewModes.length];
    const modeBtn = document.createElement("button");
    modeBtn.type = "button";
    modeBtn.className = "overview-card-action-btn";
    modeBtn.title = `Alternar visualização → ${nextMode.label}`;
    modeBtn.innerHTML = svgIcon("sun-moon", 13);
    modeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      store.state.cardsConfig[cardId].viewMode = nextMode.id;
      store.save(false, true);
      onRefresh();
    });
    actions.appendChild(modeBtn);
  }

  // Span 1 / 2 toggle
  const spanBtn = document.createElement("button");
  spanBtn.type = "button";
  spanBtn.className = `overview-card-action-btn${config.span === 2 ? " active" : ""}`;
  spanBtn.title = config.span === 2 ? "Largura normal (1 coluna)" : "Expandir largura (2 colunas)";
  spanBtn.innerHTML = svgIcon("grid", 13);
  spanBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    store.state.cardsConfig[cardId].span = config.span === 2 ? 1 : 2;
    store.save(false, true);
    onRefresh();
  });
  actions.appendChild(spanBtn);

  // Pin toggle
  const pinBtn = document.createElement("button");
  pinBtn.type = "button";
  pinBtn.className = `overview-card-action-btn${config.pinned ? " active" : ""}`;
  pinBtn.title = config.pinned ? "Desafixar card" : "Fixar card";
  pinBtn.innerHTML = svgIcon("pin", 13);
  pinBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    store.state.cardsConfig[cardId].pinned = !config.pinned;
    store.save(false, true);
    onRefresh();
  });
  actions.appendChild(pinBtn);

  // Settings modal
  const settingsBtn = document.createElement("button");
  settingsBtn.type = "button";
  settingsBtn.className = "overview-card-action-btn";
  settingsBtn.title = "Configurar card";
  settingsBtn.innerHTML = svgIcon("settings", 13);
  settingsBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    openCardSettings(cardId, ui, onRefresh);
  });
  actions.appendChild(settingsBtn);

  // Hide card
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "overview-card-action-btn";
  closeBtn.title = config.pinned ? "Desafixe antes de ocultar" : "Ocultar card";
  closeBtn.innerHTML = svgIcon("close", 13);
  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (config.pinned) {
      ui?.toast("Card fixado — desafixe primeiro para ocultar.");
      return;
    }
    removeCard(cardId, onRefresh);
  });
  actions.appendChild(closeBtn);

  header.appendChild(actions);
  card.appendChild(header);

  // Content area
  const content = document.createElement("div");
  content.className = "overview-card-content";
  card.appendChild(content);

  if (cardType?.render) {
    cardType.render(content, config, { ui, onRefresh });
  }

  // Drag & Drop Reorder
  card.addEventListener("dragstart", (e) => {
    if (config.pinned) { e.preventDefault(); return; }
    dragSourceId = cardId;
    card.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    try { e.dataTransfer.setData("text/plain", cardId); } catch (_) {}
  });
  card.addEventListener("dragend", () => {
    dragSourceId = null;
    card.classList.remove("dragging");
    document.querySelectorAll(".overview-card.drag-over").forEach(el => el.classList.remove("drag-over"));
  });
  card.addEventListener("dragover", (e) => {
    if (!dragSourceId || dragSourceId === cardId || config.pinned) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    card.classList.add("drag-over");
  });
  card.addEventListener("dragleave", () => card.classList.remove("drag-over"));
  card.addEventListener("drop", (e) => {
    e.preventDefault();
    card.classList.remove("drag-over");
    if (!dragSourceId || dragSourceId === cardId || config.pinned) return;
    reorderCards(dragSourceId, cardId, onRefresh);
  });

  // Vertical Resize Handle
  const resizeHandle = document.createElement("div");
  resizeHandle.className = "overview-card-resize";
  resizeHandle.title = "Arrastar para redimensionar altura";
  resizeHandle.textContent = "⤢";
  card.appendChild(resizeHandle);

  resizeHandle.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const startH = card.offsetHeight;
    card.draggable = false;

    const onMove = (ev) => {
      const nextH = Math.max(190, Math.min(720, Math.round(startH + (ev.clientY - startY))));
      card.style.height = `${nextH}px`;
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      card.draggable = !getCardConfig(cardId).pinned;
      store.state.cardsConfig[cardId].height = card.offsetHeight;
      store.save(false, true);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });

  return card;
}

function reorderCards(sourceId, targetId, onRefresh) {
  const lay = ensureLayoutState();
  const order = [...lay.cardOrder];
  const fromIdx = order.indexOf(sourceId);
  const toIdx = order.indexOf(targetId);
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
  const [moved] = order.splice(fromIdx, 1);
  order.splice(toIdx, 0, moved);
  lay.cardOrder = order;
  store.save(false, true);
  if (typeof onRefresh === "function") onRefresh();
}

function removeCard(cardId, onRefresh) {
  const lay = ensureLayoutState();
  lay.visibleCards = lay.visibleCards.filter(id => id !== cardId);
  store.save(false, true);
  if (typeof onRefresh === "function") onRefresh();
}

function toggleCardVisibility(cardId, ui, onRefresh) {
  const lay = ensureLayoutState();
  const isVisible = lay.visibleCards.includes(cardId);
  if (isVisible) {
    if (getCardConfig(cardId).pinned) {
      ui?.toast("Card fixado — desafixe primeiro para ocultar.");
      return;
    }
    lay.visibleCards = lay.visibleCards.filter(id => id !== cardId);
  } else {
    lay.visibleCards.push(cardId);
  }
  store.save(false, true);
  if (typeof onRefresh === "function") onRefresh();
}

function openCardSettings(cardId, ui, onRefresh) {
  if (!ui?.openModal) return;
  const config = getCardConfig(cardId);
  const cardType = CARD_TYPES[cardId];

  ui.openModal(`Configurar Card: ${config.title}`, `
    <div style="display:flex;flex-direction:column;gap:12px;">
      <div class="field">
        <label>Título do Card</label>
        <input type="text" id="cardTitleInput" value="${esc(config.title)}" placeholder="Título do card">
      </div>
      <div class="grid-2">
        <div class="field">
          <label>Cor de Destaque</label>
          <div style="display:flex;align-items:center;gap:10px;">
            <input type="color" id="cardColorInput" value="${esc(config.color)}" style="width:46px;height:36px;padding:2px;">
            <code class="mono" style="font-size:12px;color:var(--muted);" id="colorHex">${esc(config.color)}</code>
          </div>
        </div>
        <div class="field">
          <label>Ícone (emoji ou símbolo)</label>
          <input type="text" id="cardIconInput" value="${esc(config.icon)}" maxlength="3" style="font-size:17px;text-align:center;width:72px;">
        </div>
      </div>
      <div class="grid-2">
        <div class="field">
          <label>Modo de Visualização</label>
          <select id="cardModeSelect">
            ${(cardType.viewModes || []).map(m => `<option value="${esc(m.id)}" ${config.viewMode === m.id ? "selected" : ""}>${esc(m.label)}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label>Largura no Grid</label>
          <select id="cardSpanSelect">
            <option value="1" ${config.span === 1 ? "selected" : ""}>1 Coluna (Padrão)</option>
            <option value="2" ${config.span === 2 ? "selected" : ""}>2 Colunas (Expandido)</option>
          </select>
        </div>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:6px;">
        <button type="button" class="btn btn-ghost btn-sm" id="cardResetHeight">↺ Altura Automática</button>
        <div style="display:flex;gap:8px;">
          <button type="button" class="btn btn-ghost" id="cardSettingsCancel">Cancelar</button>
          <button type="button" class="btn btn-neon" id="cardSettingsSave">Salvar</button>
        </div>
      </div>
    </div>
  `, (body) => {
    const titleInput = body.querySelector("#cardTitleInput");
    const colorInput = body.querySelector("#cardColorInput");
    const colorHex = body.querySelector("#colorHex");
    const iconInput = body.querySelector("#cardIconInput");
    const modeSelect = body.querySelector("#cardModeSelect");
    const spanSelect = body.querySelector("#cardSpanSelect");

    colorInput.addEventListener("input", () => { colorHex.textContent = colorInput.value; });
    body.querySelector("#cardResetHeight").onclick = () => {
      store.state.cardsConfig[cardId].height = null;
      store.save(false, true);
      ui.toast("Altura restaurada para automática.");
      onRefresh();
    };
    body.querySelector("#cardSettingsCancel").onclick = () => ui.closeModal();
    body.querySelector("#cardSettingsSave").onclick = () => {
      const newTitle = titleInput.value.trim();
      if (!newTitle) return ui.toast("Informe um título para o card.");
      const cfg = store.state.cardsConfig[cardId];
      cfg.title = newTitle;
      cfg.color = colorInput.value;
      cfg.icon = iconInput.value.trim() || cardType.icon;
      cfg.viewMode = modeSelect.value;
      cfg.span = Number(spanSelect.value) === 2 ? 2 : 1;
      store.save(false, true);
      ui.closeModal();
      onRefresh();
    };
  });
}

/* ==================== 8 CARD RENDERERS ==================== */

function renderSaudeCard(container, config) {
  const project = store.getActiveProject();
  if (!project) { container.innerHTML = `<p class="overview-empty">Nenhum projeto ativo.</p>`; return; }

  const tasks = project.tasks || [];
  const totalTasks = tasks.length;
  const doneTasks = tasks.filter(t => t.done).length;
  const today = todayLocalYMD();
  const overdue = tasks.filter(t => !t.done && t.due && t.due < today).length;
  const taskPct = totalTasks ? Math.round((doneTasks / totalTasks) * 100) : 100;

  const ledger = (project.finance?.ledger || []).filter(l => l.valid !== false);
  const income = ledger.filter(l => l.amount > 0).reduce((s, l) => s + Number(l.amount || 0), 0);
  const expense = ledger.filter(l => l.amount < 0).reduce((s, l) => s + Math.abs(Number(l.amount || 0)), 0);
  const balance = income - expense;
  const financeScore = income === 0 && expense === 0 ? 80 : balance >= 0 ? 100 : Math.max(20, Math.round(100 - (Math.abs(balance) / Math.max(1, income)) * 60));

  const lots = project.finance?.lots || [];
  const totalQty = lots.reduce((s, l) => s + Number(l.qty || 0), 0);
  const soldQty = lots.reduce((s, l) => s + Number(l.sold || 0), 0);
  const ticketPct = totalQty ? Math.round((soldQty / totalQty) * 100) : 0;

  const overduePenalty = Math.min(30, overdue * 8);
  const health = Math.max(0, Math.min(100, Math.round((taskPct * 0.55) + (financeScore * 0.45) - overduePenalty)));
  const healthColor = health >= 75 ? "var(--pos)" : health >= 45 ? "var(--warn)" : "var(--neg)";

  if (config.viewMode === "bars") {
    container.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:12px;">
        <div>
          <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;">
            <span>Score Geral de Saúde</span><strong class="mono" style="color:${healthColor}">${health}%</strong>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${health}%;background:${healthColor};"></div></div>
        </div>
        <div>
          <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;">
            <span>Conclusão de Tarefas (${doneTasks}/${totalTasks})</span><strong class="mono">${taskPct}%</strong>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${taskPct}%;"></div></div>
        </div>
        <div>
          <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;">
            <span>Bilheteria Vendida (${soldQty}/${totalQty})</span><strong class="mono">${ticketPct}%</strong>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${ticketPct}%;background:var(--neon-purple);"></div></div>
        </div>
        <div class="ov-row" style="margin-bottom:0;">
          <span>Tarefas em atraso</span>
          <strong class="mono ${overdue > 0 ? "c-neg" : "c-pos"}">${overdue}</strong>
        </div>
      </div>
    `;
    return;
  }

  const r = 42;
  const circ = 2 * Math.PI * r;
  const offset = circ - (health / 100) * circ;

  const pendingBills = (project.finance?.ledger || []).filter(l => l.payStatus === "pending" || l.payStatus === "overdue").length;
  const blockedTasks = (project.tasks || []).filter(t => {
    if (t.done || t.status === "done" || !Array.isArray(t.blockedBy) || !t.blockedBy.length) return false;
    return t.blockedBy.some(bid => {
      const dep = (project.tasks || []).find(x => x.id === bid);
      return dep && !dep.done && dep.status !== "done";
    });
  }).length;

  container.innerHTML = `
    <div style="display:flex;align-items:center;gap:18px;flex-wrap:wrap;">
      <svg width="106" height="106" viewBox="0 0 106 106" style="flex-shrink:0;" aria-label="Saúde ${health}%">
        <circle cx="53" cy="53" r="${r}" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="9"></circle>
        <circle cx="53" cy="53" r="${r}" fill="none" stroke="${healthColor}" stroke-width="9"
          stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"
          transform="rotate(-90 53 53)"></circle>
        <text x="53" y="50" text-anchor="middle" fill="var(--text)" font-family="var(--font-mono)" font-size="20" font-weight="700">${health}%</text>
        <text x="53" y="66" text-anchor="middle" fill="var(--muted)" font-size="10">SAÚDE</text>
      </svg>
      <div class="ov-kpi-grid" style="flex:1;min-width:170px;">
        <div class="ov-kpi">
          <div class="ov-kpi-label">TAREFAS</div>
          <div class="ov-kpi-val">${doneTasks}/${totalTasks}</div>
        </div>
        <div class="ov-kpi">
          <div class="ov-kpi-label">ATRASADAS</div>
          <div class="ov-kpi-val ${overdue > 0 ? "c-neg" : "c-pos"}">${overdue}</div>
        </div>
        <div class="ov-kpi">
          <div class="ov-kpi-label">BILHETERIA</div>
          <div class="ov-kpi-val">${ticketPct}%</div>
        </div>
        <div class="ov-kpi">
          <div class="ov-kpi-label">SALDO</div>
          <div class="ov-kpi-val ${balance >= 0 ? "c-pos" : "c-neg"}" style="font-size:13px;">${fmtBRL(balance)}</div>
        </div>
      </div>
    </div>
    ${(pendingBills > 0 || blockedTasks > 0) ? `
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;padding-top:8px;border-top:1px solid var(--border);">
        ${pendingBills > 0 ? `<button type="button" class="pay-status-pill pending" data-ov-alert="finance" title="Abrir lançamentos pendentes no Financeiro">${svgIcon("alert", 11)} ${pendingBills} conta(s) pendente(s)</button>` : ""}
        ${blockedTasks > 0 ? `<button type="button" class="task-blocked-badge" style="cursor:pointer;" data-ov-alert="tasks" title="Ver tarefas bloqueadas">${svgIcon("lock", 11)} ${blockedTasks} tarefa(s) bloqueada(s)</button>` : ""}
      </div>
    ` : ""}
  `;
  container.querySelectorAll("[data-ov-alert]").forEach(btn => {
    btn.onclick = () => window.navigateTo?.(btn.dataset.ovAlert);
  });
}

function renderFinanceiroCard(container, config) {
  const project = store.getActiveProject();
  if (!project) { container.innerHTML = `<p class="overview-empty">Nenhum projeto ativo.</p>`; return; }

  const ledger = project.finance?.ledger || [];
  const validLedger = ledger.filter(l => l.valid !== false);
  const totalEntrada = validLedger.filter(l => Number(l.amount) > 0).reduce((a, b) => a + Number(b.amount || 0), 0);
  const totalSaida = validLedger.filter(l => Number(l.amount) < 0).reduce((a, b) => a + Math.abs(Number(b.amount || 0)), 0);
  const saldo = totalEntrada - totalSaida;

  const lots = project.finance?.lots || [];
  const totalBilheteria = lots.reduce((a, b) => a + Number(b.sold || 0) * Number(b.price || 0), 0);

  if (config.viewMode === "lots") {
    container.innerHTML = `
      <div class="ov-kpi" style="margin-bottom:10px;display:flex;justify-content:space-between;align-items:center;">
        <span class="ov-kpi-label" style="margin:0;">TOTAL BILHETERIA</span>
        <span class="ov-kpi-val c-pos">${fmtBRL(totalBilheteria)}</span>
      </div>
      ${lots.length === 0
        ? `<p class="overview-empty">Nenhum lote cadastrado.</p>`
        : lots.slice(0, 5).map(lot => {
            const pct = lot.qty ? Math.min(100, Math.round((Number(lot.sold || 0) / Number(lot.qty)) * 100)) : 0;
            const rev = Number(lot.sold || 0) * Number(lot.price || 0);
            return `
              <div style="margin-bottom:8px;">
                <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:3px;">
                  <span>${esc(lot.name)} <span style="color:var(--muted);">(${lot.sold || 0}/${lot.qty || 0})</span></span>
                  <strong class="mono c-pos">${fmtBRL(rev)}</strong>
                </div>
                <div class="progress-track"><div class="progress-fill" style="width:${pct}%;"></div></div>
              </div>
            `;
          }).join("")}
    `;
    return;
  }

  container.innerHTML = `
    <div class="ov-kpi-grid">
      <div class="ov-kpi">
        <div class="ov-kpi-label">ENTRADAS</div>
        <div class="ov-kpi-val c-pos">${fmtBRL(totalEntrada)}</div>
      </div>
      <div class="ov-kpi">
        <div class="ov-kpi-label">SAÍDAS</div>
        <div class="ov-kpi-val c-neg">${fmtBRL(totalSaida)}</div>
      </div>
      <div class="ov-kpi">
        <div class="ov-kpi-label">SALDO</div>
        <div class="ov-kpi-val ${saldo >= 0 ? "c-pos" : "c-neg"}">${fmtBRL(saldo)}</div>
      </div>
      <div class="ov-kpi">
        <div class="ov-kpi-label">BILHETERIA</div>
        <div class="ov-kpi-val c-pos">${fmtBRL(totalBilheteria)}</div>
      </div>
    </div>
    <div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border);">
      <div style="font-size:11px;color:var(--muted);margin-bottom:6px;font-weight:600;">Últimos lançamentos</div>
      ${ledger.length === 0
        ? `<p class="overview-empty" style="padding:8px;">Sem lançamentos registrados.</p>`
        : ledger.slice(-3).reverse().map(l => {
            const val = Number(l.amount || 0);
            return `
              <div class="ov-row" style="cursor:pointer;" data-nav-mod="finance">
                <span class="ov-row-title">${esc(l.desc || l.category || "Lançamento")}</span>
                <span class="mono ${val >= 0 ? "c-pos" : "c-neg"}" style="font-weight:700;font-size:12px;">${fmtBRL(val)}</span>
              </div>
            `;
          }).join("")}
    </div>
  `;

  container.querySelectorAll("[data-nav-mod]").forEach(el => {
    el.onclick = () => window.navigateTo?.("finance");
  });
}

function renderTarefasCard(container, config, { ui, onRefresh }) {
  const project = store.getActiveProject();
  if (!project) { container.innerHTML = `<p class="overview-empty">Nenhum projeto ativo.</p>`; return; }

  const tasks = project.tasks || [];
  const total = tasks.length;
  const done = tasks.filter(t => t.done).length;
  const doing = tasks.filter(t => !t.done && (t.column === "doing" || t.status === "doing")).length;
  const todo = Math.max(0, total - done - doing);

  const today = todayLocalYMD();
  const pending = tasks.filter(t => !t.done);
  const shown = config.viewMode === "urgent"
    ? pending.filter(t => t.priority === "Crítica" || t.priority === "Alta" || (t.due && t.due <= today)).slice(0, 6)
    : pending.slice(0, 5);

  container.innerHTML = `
    <div class="ov-kpi-grid cols-4" style="margin-bottom:10px;">
      <div class="ov-kpi"><div class="ov-kpi-label">TOTAL</div><div class="ov-kpi-val">${total}</div></div>
      <div class="ov-kpi"><div class="ov-kpi-label">A FAZER</div><div class="ov-kpi-val c-blue">${todo}</div></div>
      <div class="ov-kpi"><div class="ov-kpi-label">FAZENDO</div><div class="ov-kpi-val" style="color:var(--warn);">${doing}</div></div>
      <div class="ov-kpi"><div class="ov-kpi-label">FEITAS</div><div class="ov-kpi-val c-pos">${done}</div></div>
    </div>
    <div style="font-size:11.5px;color:var(--muted);margin-bottom:6px;font-weight:600;">
      ${config.viewMode === "urgent" ? "Urgentes & Prazos Próximos" : "Próximas Tarefas"}
    </div>
    ${shown.length === 0
      ? `<p class="overview-empty" style="padding:10px;">${config.viewMode === "urgent" ? "Nenhuma tarefa crítica pendente." : "Todas as tarefas foram concluídas!"}</p>`
      : shown.map(t => {
          const prioClass = t.priority === "Crítica" ? "chip-pink" : t.priority === "Alta" ? "chip-warn" : "chip-blue";
          return `
            <div class="ov-row">
              <input type="checkbox" data-ov-chk="${esc(t.id)}" ${t.done ? "checked" : ""} style="cursor:pointer;flex-shrink:0;">
              <span class="ov-row-title" data-ov-open="${esc(t.id)}" style="cursor:pointer;">${esc(t.title)}</span>
              ${t.due ? `<span class="mono" style="font-size:10.5px;color:${t.due < today ? "var(--neg)" : "var(--muted)"};">${esc(t.due.slice(5))}</span>` : ""}
              <span class="chip ${prioClass}" style="font-size:10px;">${esc(t.priority || "Média")}</span>
            </div>
          `;
        }).join("")}
  `;

  container.querySelectorAll("[data-ov-chk]").forEach(chk => {
    chk.onchange = () => {
      const task = tasks.find(x => x.id === chk.dataset.ovChk);
      if (!task) return;
      task.done = chk.checked;
      task.column = task.done ? "done" : "todo";
      task.status = task.column;
      if (task.done) task.doneAt = Date.now();
      store.save(true);
      onRefresh();
    };
  });

  container.querySelectorAll("[data-ov-open]").forEach(el => {
    el.onclick = () => {
      const task = tasks.find(x => x.id === el.dataset.ovOpen);
      if (task) openTaskModal(task, ui);
    };
  });
}

function renderCalendarioCard(container, config) {
  const project = store.getActiveProject();
  if (!project) { container.innerHTML = `<p class="overview-empty">Nenhum projeto ativo.</p>`; return; }

  const today = todayLocalYMD();
  const events = [...(project.calendar || [])].sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
  const upcoming = events.filter(e => !e.date || e.date >= today);
  const shown = (upcoming.length ? upcoming : events).slice(0, 6);

  if (shown.length === 0) {
    container.innerHTML = `<p class="overview-empty">Nenhum evento agendado no calendário.</p>`;
    return;
  }

  if (config.viewMode === "compact") {
    container.innerHTML = shown.map(e => {
      const d = parseLocalDate(e.date);
      const dateTxt = d ? d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) : "—";
      return `
        <div class="ov-row" style="cursor:pointer;" data-cal-go="1">
          <span class="mono" style="font-size:11px;color:${e.date === today ? "var(--neon-cyan)" : "var(--muted)"};">${dateTxt}</span>
          <span class="ov-row-title">${esc(e.title)}</span>
          <span class="mono" style="font-size:11px;color:var(--muted);">${esc(e.time || "")}</span>
        </div>
      `;
    }).join("");
  } else {
    container.innerHTML = shown.map(e => {
      const d = parseLocalDate(e.date);
      const day = d ? String(d.getDate()).padStart(2, "0") : "--";
      const mon = d ? d.toLocaleString("pt-BR", { month: "short" }).replace(".", "") : "---";
      const chipCls = e.category === "Evento" ? "chip-cyan" : e.category === "Técnica" ? "chip-purple" : "chip-blue";
      return `
        <div class="ov-row" style="cursor:pointer;${e.date === today ? "border-color:var(--neon-cyan);" : ""}" data-cal-go="1">
          <div class="ov-cal-badge">
            <span class="ov-cal-day">${day}</span>
            <span class="ov-cal-mon">${esc(mon)}</span>
          </div>
          <div style="flex:1;min-width:0;">
            <div class="ov-row-title" style="font-weight:600;">${esc(e.title)}</div>
            <div style="font-size:11px;color:var(--muted);">${esc(e.time || "Dia todo")}</div>
          </div>
          <span class="chip ${chipCls}" style="font-size:10px;">${esc(e.category || "Geral")}</span>
        </div>
      `;
    }).join("");
  }

  container.querySelectorAll("[data-cal-go]").forEach(el => {
    el.onclick = () => window.navigateTo?.("calendar");
  });
}

function renderEquipeCard(container, config) {
  const project = store.getActiveProject();
  if (!project) { container.innerHTML = `<p class="overview-empty">Nenhum projeto ativo.</p>`; return; }

  const team = project.team || {};
  const chats = team.chats || [];
  const activities = team.activities || [];
  const boardNodes = team.board?.nodes || team.board?.stickies || [];

  if (config.viewMode === "chats") {
    container.innerHTML = chats.length === 0
      ? `<p class="overview-empty">Nenhum canal de equipe criado.</p>`
      : chats.slice(0, 6).map(c => `
        <div class="ov-row" style="cursor:pointer;" data-team-go="1">
          <span>${svgIcon("messages", 14)}</span>
          <span class="ov-row-title">${esc(c.name)}</span>
          <span class="mono" style="font-size:11px;color:var(--muted);">${c.messages?.length || 0} msgs</span>
        </div>
      `).join("");
  } else {
    container.innerHTML = `
      <div class="ov-kpi-grid" style="margin-bottom:10px;">
        <div class="ov-kpi"><div class="ov-kpi-label">CANAIS</div><div class="ov-kpi-val">${chats.length}</div></div>
        <div class="ov-kpi"><div class="ov-kpi-label">POST-ITS NO MURAL</div><div class="ov-kpi-val">${boardNodes.length}</div></div>
      </div>
      <div style="font-size:11.5px;color:var(--muted);margin-bottom:6px;font-weight:600;">Canais & Atividades</div>
      ${chats.slice(0, 2).map(c => `
        <div class="ov-row" style="cursor:pointer;" data-team-go="1">
          <span>${svgIcon("messages", 14)}</span>
          <span class="ov-row-title">${esc(c.name)}</span>
          <span class="mono" style="font-size:11px;color:var(--muted);">${c.messages?.length || 0} msgs</span>
        </div>
      `).join("")}
      ${activities.slice(0, 3).map(a => `
        <div class="ov-row" style="cursor:pointer;" data-team-go="1">
          <span>${svgIcon("notes", 14)}</span>
          <span class="ov-row-title">${esc(a.user ? `${a.user} ${a.text || ""}` : (a.text || a.title || a.action || "Atividade"))}</span>
          <span class="mono" style="font-size:10.5px;color:var(--muted);">${esc(a.ts || (a.time ? new Date(a.time).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : ""))}</span>
        </div>
      `).join("")}
      ${chats.length === 0 && activities.length === 0 ? `<p class="overview-empty" style="padding:8px;">Sem movimentações na equipe.</p>` : ""}
    `;
  }

  container.querySelectorAll("[data-team-go]").forEach(el => {
    el.onclick = () => window.navigateTo?.("team");
  });
}

function renderMencoesCard(container, config) {
  const project = store.getActiveProject();
  if (!project) { container.innerHTML = `<p class="overview-empty">Nenhum projeto ativo.</p>`; return; }

  const hits = [];
  const regex = /(@[\wÀ-ÿ.-]+|#[\wÀ-ÿ-]+)/g;

  const scan = (text, sourceLabel, moduleId) => {
    if (!text) return;
    const found = String(text).match(regex);
    if (!found) return;
    const unique = [...new Set(found)].slice(0, 4);
    hits.push({ tokens: unique, excerpt: String(text).slice(0, 72), sourceLabel, moduleId });
  };

  (project.tasks || []).forEach(t => scan(`${t.title || ""} ${t.notes || ""}`, `Tarefa: ${t.title}`, "tasks"));
  (project.notes || []).forEach(n => scan(`${n.title || ""} ${n.body || ""}`, `Nota: ${n.title}`, "notes"));
  (project.team?.chats || []).forEach(c => {
    (c.messages || []).slice(-10).forEach(m => scan(m.text, `Chat #${c.name}`, "team"));
  });
  (project.aiChat?.messages || []).slice(-10).forEach(m => scan(m.text, "Chat IA", "ai"));

  const shown = hits.slice(0, config.viewMode === "compact" ? 7 : 5);
  if (shown.length === 0) {
    container.innerHTML = `<p class="overview-empty">Nenhuma menção @ ou # encontrada neste projeto.</p>`;
    return;
  }

  container.innerHTML = shown.map(h => `
    <div class="ov-row" style="cursor:pointer;flex-direction:column;align-items:flex-start;gap:4px;" data-m-mod="${esc(h.moduleId)}">
      <div style="display:flex;justify-content:space-between;width:100%;gap:8px;align-items:center;">
        <span style="font-size:11px;font-weight:600;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(h.sourceLabel)}</span>
        <div style="display:flex;gap:4px;flex-wrap:wrap;">
          ${h.tokens.map(tk => `<span class="chip ${tk.startsWith("@") ? "chip-cyan" : "chip-purple"}" style="font-size:10px;padding:1px 6px;">${esc(tk)}</span>`).join("")}
        </div>
      </div>
      ${config.viewMode !== "compact" ? `<div style="font-size:12px;color:var(--text);opacity:0.9;width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(h.excerpt)}</div>` : ""}
    </div>
  `).join("");

  container.querySelectorAll("[data-m-mod]").forEach(el => {
    el.onclick = () => window.navigateTo?.(el.dataset.mMod);
  });
}

function renderTagsCard(container, config) {
  const project = store.getActiveProject();
  if (!project) { container.innerHTML = `<p class="overview-empty">Nenhum projeto ativo.</p>`; return; }

  const tags = collectAllTags(project);
  if (tags.length === 0) {
    container.innerHTML = `<p class="overview-empty">Nenhuma tag cadastrada ainda.</p>`;
    return;
  }

  if (config.viewMode === "list") {
    container.innerHTML = tags.slice(0, 7).map(t => `
      <div class="ov-row" style="cursor:pointer;" data-tags-go="1">
        <span class="chip" style="border-color:${esc(t.color)};color:${esc(t.color)};background:${esc(t.color)}18;">#${esc(t.name)}</span>
        <span class="mono" style="font-size:11.5px;color:var(--muted);">${t.count} uso(s)</span>
      </div>
    `).join("");
  } else {
    container.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;gap:7px;">
        ${tags.slice(0, 18).map(t => `
          <button type="button" class="chip" data-tags-go="1" style="cursor:pointer;border-color:${esc(t.color)};color:${esc(t.color)};background:${esc(t.color)}18;padding:4px 10px;">
            #${esc(t.name)} <strong class="mono" style="margin-left:4px;opacity:0.8;">${t.count}</strong>
          </button>
        `).join("")}
      </div>
    `;
  }

  container.querySelectorAll("[data-tags-go]").forEach(el => {
    el.onclick = () => window.navigateTo?.("tags");
  });
}

function renderThroughputCard(container, config) {
  const project = store.getActiveProject();
  if (!project) { container.innerHTML = `<p class="overview-empty">Nenhum projeto ativo.</p>`; return; }

  const history = store.getThroughputHistory(12);
  if (!history || history.length === 0) {
    const doneNow = (project.tasks || []).filter(t => t.done).length;
    container.innerHTML = `
      <div class="overview-empty" style="padding:20px 10px;">
        <div style="margin-bottom:8px;color:var(--neon-cyan);">${svgIcon("trending-up", 30)}</div>
        <div style="font-weight:600;color:var(--text);margin-bottom:4px;">Sem histórico semanal ainda</div>
        <div>Conclua tarefas no Kanban para gerar a curva de throughput. (${doneNow} concluída(s) atualmente)</div>
      </div>
    `;
    return;
  }

  const totalDone = history.reduce((sum, h) => sum + Number(h.done || 0), 0);
  const avg = (totalDone / history.length).toFixed(1);
  const lastWeek = history[history.length - 1];

  if (config.viewMode === "table") {
    container.innerHTML = `
      <table style="width:100%;font-size:11.5px;border-collapse:collapse;">
        <thead>
          <tr style="color:var(--muted);border-bottom:1px solid var(--border);text-align:left;">
            <th style="padding:4px 6px;">Semana</th>
            <th style="padding:4px 6px;">Concluídas</th>
            <th style="padding:4px 6px;">Features</th>
            <th style="padding:4px 6px;">Bugs</th>
          </tr>
        </thead>
        <tbody>
          ${history.slice(-6).reverse().map(h => `
            <tr style="border-bottom:1px solid var(--border);">
              <td class="mono" style="padding:5px 6px;">${esc(h.week)}</td>
              <td class="mono c-pos" style="padding:5px 6px;font-weight:700;">${h.done || 0}</td>
              <td class="mono" style="padding:5px 6px;">${h.byType?.feature || 0}</td>
              <td class="mono" style="padding:5px 6px;">${h.byType?.bug || 0}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    `;
    return;
  }

  // Offline-first inline SVG area + bar chart (zero external Chart.js dependency)
  const W = 420;
  const H = 155;
  const padL = 28;
  const padR = 12;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = Math.max(1, ...history.map(h => Number(h.done || 0)));
  const accent = config.color || "#38bdf8";

  const pts = history.map((h, i) => {
    const x = history.length === 1 ? padL + plotW / 2 : padL + (i / (history.length - 1)) * plotW;
    const y = padT + plotH - ((Number(h.done || 0) / maxVal) * plotH);
    return { x, y, h };
  });

  const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${pts[pts.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${pts[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:155px;display:block;" role="img" aria-label="Gráfico de Throughput Semanal">
      <defs>
        <linearGradient id="tpGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${esc(accent)}" stop-opacity="0.35"></stop>
          <stop offset="100%" stop-color="${esc(accent)}" stop-opacity="0.02"></stop>
        </linearGradient>
      </defs>
      <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="rgba(255,255,255,0.08)" stroke-dasharray="3 3"></line>
      <line x1="${padL}" y1="${padT + plotH / 2}" x2="${W - padR}" y2="${padT + plotH / 2}" stroke="rgba(255,255,255,0.06)" stroke-dasharray="3 3"></line>
      <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="rgba(255,255,255,0.14)"></line>
      <text x="${padL - 5}" y="${padT + 4}" text-anchor="end" fill="var(--muted)" font-size="9" font-family="var(--font-mono)">${maxVal}</text>
      <text x="${padL - 5}" y="${padT + plotH + 3}" text-anchor="end" fill="var(--muted)" font-size="9" font-family="var(--font-mono)">0</text>
      <path d="${areaPath}" fill="url(#tpGrad)"></path>
      <path d="${linePath}" fill="none" stroke="${esc(accent)}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"></path>
      ${pts.map(p => `
        <g>
          <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="${esc(accent)}" stroke="var(--bg)" stroke-width="1.8">
            <title>${esc(p.h.week)}: ${p.h.done || 0} concluída(s)</title>
          </circle>
          <text x="${p.x.toFixed(1)}" y="${H - 7}" text-anchor="middle" fill="var(--muted)" font-size="8.5" font-family="var(--font-mono)">${esc(String(p.h.week).slice(-3))}</text>
        </g>
      `).join("")}
    </svg>
    <div style="margin-top:8px;font-size:11.5px;color:var(--muted);display:flex;gap:14px;flex-wrap:wrap;">
      <span><strong>Total (12 sem):</strong> <span class="mono">${totalDone}</span></span>
      <span><strong>Média/sem:</strong> <span class="mono">${avg}</span></span>
      <span><strong>Atual:</strong> <span class="mono">${esc(lastWeek?.week || "—")}</span></span>
    </div>
  `;
}

/* ==================== BOTTOM DOCK MENU ==================== */

export function createDockMenu({ ui, onRefresh }) {
  const lay = ensureLayoutState();
  const visible = new Set(lay.visibleCards);

  const dock = document.createElement("div");
  dock.id = "overviewDock";
  dock.className = `overview-dock${lay.dockOpen ? " open" : ""}`;

  const left = document.createElement("div");
  left.className = "overview-dock-left";
  left.innerHTML = `<h4 class="overview-dock-title">Cards</h4>`;

  const cardsWrap = document.createElement("div");
  cardsWrap.className = "overview-dock-cards";

  Object.values(CARD_TYPES).forEach(cardType => {
    const cfg = getCardConfig(cardType.id);
    const isVis = visible.has(cardType.id);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `dock-card-btn${isVis ? " active" : ""}`;
    btn.dataset.cardId = cardType.id;
    btn.title = isVis ? `Ocultar ${cfg.title}` : `Mostrar ${cfg.title}`;
    btn.innerHTML = `<span>${renderCardIconHtml(cfg.icon, cardType.id, 14)}</span><span>${esc(cfg.title)}</span>`;
    btn.addEventListener("click", () => toggleCardVisibility(cardType.id, ui, onRefresh));
    cardsWrap.appendChild(btn);
  });

  left.appendChild(cardsWrap);
  dock.appendChild(left);

  const right = document.createElement("div");
  right.style.cssText = "display:flex;align-items:center;gap:8px;flex-shrink:0;";

  const closeDockBtn = document.createElement("button");
  closeDockBtn.type = "button";
  closeDockBtn.className = "btn btn-ghost btn-sm";
  closeDockBtn.innerHTML = `Fechar ${svgIcon("close", 13)}`;
  closeDockBtn.addEventListener("click", () => hideDock());
  right.appendChild(closeDockBtn);

  dock.appendChild(right);
  return dock;
}

export function showDock() {
  const dock = document.getElementById("overviewDock");
  const lay = ensureLayoutState();
  lay.dockOpen = true;
  if (dock) dock.classList.add("open");
  store.save(false, true);
}

export function hideDock() {
  const dock = document.getElementById("overviewDock");
  const lay = ensureLayoutState();
  lay.dockOpen = false;
  if (dock) dock.classList.remove("open");
  store.save(false, true);
}

export function toggleDock() {
  const lay = ensureLayoutState();
  if (lay.dockOpen) hideDock();
  else showDock();
}
