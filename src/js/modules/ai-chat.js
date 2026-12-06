import { store, DEFAULT_STAGEOS_AGENT_PROFILE } from "../store.js";
import { collab } from "../collab.js";
import { renderMentionLinks } from "../mentions.js";
import { esc, normalizeAgentText, renderSafeMarkdown, nextSeqId, bindPanelResize } from "../utils/helpers.js";
import { renderReactionsHtml, showEmojiPicker } from "../utils/reactions.js";
import { svgIcon } from "../utils/icons.js";
import { openFullEmojiPicker } from "../utils/emoji-catalog.js";
import { syncShotgunToProject } from "../utils/shotgun.js";
import { notifyMention } from "./notifications.js";

// Sidebar submenu: "chats" | "saved" | "prefs" | "bot"
let sidebarTab = "chats";
// activeRoomId: "general" | "grp-..." | "dm-..." | "bot-..."
let activeRoomId = "general";
let generalTargetBotId = "auto"; // "auto" | "all" | "<botId>"
let chatSearchQuery = "";
let replyDraft = null; // { id, sender, snippet, roomId }
let pendingJumpMsgId = null;
let pendingAttachments = []; // [{ id, name, path, size, mime, textPreview, dataUrl }]
let auditDrawerOpen = false;
const downloadedFilePaths = []; // [{ name, path, savedAt }]

const SLASH_PROMPTS = [
  {
    cmd: "/resumo-evento",
    label: "Resumo executivo do evento",
    prompt: "Faça um resumo executivo completo do evento ativo: saúde geral, tarefas críticas pendentes, saldo financeiro, bilheteria e próximos marcos."
  },
  {
    cmd: "/auditoria-financeira",
    label: "Auditoria financeira e reembolsos",
    prompt: "Analise todo o financeiro do projeto: entradas, saídas, saldo líquido, margem, orçado vs realizado por categoria, reembolsos pendentes e riscos de caixa."
  },
  {
    cmd: "/cadastrar-contatos",
    label: "Cadastrar contatos no CRM",
    prompt: "Cadastre no CRM os contatos abaixo usando crm_bulk_add (nome, categoria, status, telefone, email e observações):\n"
  },
  {
    cmd: "/criar-cronograma",
    label: "Criar cronograma de tarefas e marcos",
    prompt: "Crie um cronograma estruturado de pré-produção e dia do evento usando task_bulk_add e calendar_add com prioridades e prazos realistas."
  },
  {
    cmd: "/importar-shotgun",
    label: "Sincronizar eventos/vendas da Shotgun",
    prompt: "Sincronize os dados da Shotgun (eventos, lotes, vendas e compradores) para o projeto ativo usando shotgun_sync."
  },
  {
    cmd: "/briefing-evento",
    label: "Gerar briefing, checklist e orçamento base",
    prompt: "Gere um briefing executivo completo do evento atual (conceito, público, estrutura), um checklist inicial via task_bulk_add e um orçamento base estimado via finance_add."
  }
];

const pinCycleIndex = new Map();
const unlockedGroups = new Set(["general"]);
const thinkingBots = new Set();
const rateTracker = new Map();
const typingPeers = new Map(); // key -> { roomId, user, expiresAt }
let lastTypingSentAt = 0;
let typingStopTimer = null;
let lastMountArgs = null;
const multiSelect = { selectedMsgIds: new Set(), mode: false };

// Exactly 23 rotating status variations displayed alongside the AI thinking bar
export const AI_THINKING_PHRASES = [
  "Elaborando resposta...",
  "Checando skills...",
  "Analisando contexto do projeto...",
  "Consultando tarefas e prazos...",
  "Verificando fluxo financeiro...",
  "Cruzando dados do CRM...",
  "Inspecionando agenda e marcos...",
  "Mapeando prioridades críticas...",
  "Sintetizando informações...",
  "Validando permissões do agente...",
  "Estruturando plano de ação...",
  "Revisando histórico da conversa...",
  "Checando tags e dependências...",
  "Calculando indicadores do evento...",
  "Avaliando melhores opções...",
  "Conectando referências e notas...",
  "Organizando tópicos principais...",
  "Refinando clareza da resposta...",
  "Verificando consistência dos dados...",
  "Preparando recomendações práticas...",
  "Ajustando tom e formatação...",
  "Conferindo detalhes finais...",
  "Finalizando resposta..."
];

const aiThinkingState = {
  active: false,
  botName: "",
  phraseIndex: 0,
  expanded: false,
  logLines: [],
  streamReasoning: "",
  timer: null
};

function updateThinkingDom() {
  const root = lastMountArgs?.root;
  if (!root || store.state.activeModule !== "ai") return;
  const bar = root.querySelector("#aiThinkingBar");
  if (!bar) return;
  const phraseEl = bar.querySelector("#aiThinkingPhrase");
  const logEl = bar.querySelector("#aiThinkingLog");
  if (phraseEl) {
    phraseEl.textContent = AI_THINKING_PHRASES[aiThinkingState.phraseIndex % AI_THINKING_PHRASES.length];
  }
  if (logEl) {
    const content = aiThinkingState.streamReasoning.trim()
      ? aiThinkingState.streamReasoning
      : aiThinkingState.logLines.join("\n");
    logEl.textContent = content || "Aguardando retorno do modelo...";
    logEl.scrollTop = logEl.scrollHeight;
  }
}

function startThinkingLog(botName) {
  aiThinkingState.active = true;
  aiThinkingState.botName = botName || "StageBot";
  aiThinkingState.phraseIndex = Math.floor(Math.random() * AI_THINKING_PHRASES.length);
  aiThinkingState.streamReasoning = "";
  aiThinkingState.logLines = [`[${new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}] ${AI_THINKING_PHRASES[aiThinkingState.phraseIndex]}`];
  if (aiThinkingState.timer) clearInterval(aiThinkingState.timer);
  aiThinkingState.timer = setInterval(() => {
    if (!aiThinkingState.active) return;
    aiThinkingState.phraseIndex = (aiThinkingState.phraseIndex + 1) % AI_THINKING_PHRASES.length;
    const phrase = AI_THINKING_PHRASES[aiThinkingState.phraseIndex];
    const ts = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    aiThinkingState.logLines.push(`[${ts}] ${phrase}`);
    if (aiThinkingState.logLines.length > 30) aiThinkingState.logLines.shift();
    updateThinkingDom();
  }, 1900);
}

function appendThinkingChunk(chunk) {
  if (!chunk) return;
  aiThinkingState.streamReasoning += chunk;
  updateThinkingDom();
}

function stopThinkingLog() {
  aiThinkingState.active = false;
  if (aiThinkingState.timer) {
    clearInterval(aiThinkingState.timer);
    aiThinkingState.timer = null;
  }
}

export { normalizeAgentText };

export function renderMarkdown(raw) {
  return renderSafeMarkdown(raw, { transformMentions: renderMentionLinks });
}

function getActiveAgentProfile() {
  const s = store.state.settings || {};
  const profiles = Array.isArray(s.aiProfiles) && s.aiProfiles.length
    ? s.aiProfiles
    : [DEFAULT_STAGEOS_AGENT_PROFILE || {
        id: "agent-stageos",
        name: "StageBot",
        model: s.aiModel || "combo1",
        respondMode: "mention",
        instructions: "Você é o StageBot, assistente oficial do STAGE//OS. Responda sempre no idioma do usuário.",
        groups: {}
      }];
  return profiles.find(p => p.id === s.activeAiProfileId) || profiles[0];
}

function ensureAiChat(proj) {
  if (!proj.aiChat || typeof proj.aiChat !== "object") {
    proj.aiChat = { general: [], direct: {}, groups: [], savedMsgIds: [], pinnedByRoom: {}, botConfigs: {} };
  }
  const ai = proj.aiChat;
  if (!Array.isArray(ai.general)) ai.general = [];
  if (!ai.direct || typeof ai.direct !== "object") ai.direct = {};
  if (!Array.isArray(ai.groups)) ai.groups = [];
  if (!Array.isArray(ai.savedMsgIds)) ai.savedMsgIds = [];
  if (!ai.pinnedByRoom || typeof ai.pinnedByRoom !== "object") ai.pinnedByRoom = {};
  if (!ai.botConfigs || typeof ai.botConfigs !== "object") ai.botConfigs = {};

  // One-time gentle migration from legacy proj.team.chats if present
  if (Array.isArray(proj.team?.chats) && proj.team.chats.length && !ai._migratedTeamChats) {
    proj.team.chats.forEach(c => {
      if (!c || c.id === "grp-geral") return;
      if (!ai.groups.some(g => g.id === c.id)) {
        ai.groups.push({
          id: c.id,
          name: c.name || "Grupo",
          type: c.type === "dm" ? "dm" : "group",
          password: c.password || "",
          admins: Array.isArray(c.admins) ? [...c.admins] : [store.session.name],
          members: Array.isArray(c.members) ? [...c.members] : [],
          botConfigs: {},
          messages: (c.messages || []).map(m => ({
            id: m.id || ("M" + Date.now().toString(36)),
            senderType: "human",
            authorId: m.authorId || m.author || "member",
            authorName: m.author || "Membro",
            color: m.color || "#00f0b5",
            content: m.text || "",
            ts: m.ts || ""
          }))
        });
      }
    });
    ai._migratedTeamChats = true;
  }

  return ai;
}

function getAllConnectedBots() {
  const activeProf = getActiveAgentProfile();
  const baseMine = collab.getMyBot ? collab.getMyBot() : {
    id: `bot-${store.session.sessionId}`,
    ownerId: store.session.sessionId,
    ownerName: store.session.name,
    ownerColor: store.session.color,
    enabled: true
  };
  const mine = {
    ...baseMine,
    name: (activeProf?.name || baseMine.name || "StageBot").trim(),
    model: activeProf?.model || store.state.settings?.aiModel || baseMine.model || "combo1",
    respondMode: activeProf?.respondMode || "mention",
    profileId: activeProf?.id || "agent-stageos",
    isMine: true
  };
  const list = [mine];
  for (const [peerId, peer] of collab.peers.entries()) {
    const b = peer.bot || {
      id: `bot-${peerId}`,
      name: `Bot de ${peer.user?.name || "Colab"}`,
      ownerId: peerId,
      ownerName: peer.user?.name || "Colab",
      ownerColor: peer.user?.color || "#a855f7",
      model: "remoto",
      enabled: true,
      accessMode: "all",
      allowOthersInGeneral: true,
      allowOthersPrivate: true,
      allowOthersExecuteActions: false,
      autoRespondGeneral: false
    };
    list.push({ ...b, isMine: false });
  }
  return list;
}

function refreshIfActive() {
  if (store.state.activeModule === "ai" && lastMountArgs) {
    renderAiChat(lastMountArgs.root, lastMountArgs.ui, lastMountArgs.appInfo);
  }
}

function getRoomMessages(ai, roomId) {
  if (roomId === "general") return ai.general;
  const grp = ai.groups.find(g => g.id === roomId);
  if (grp) {
    if (!Array.isArray(grp.messages)) grp.messages = [];
    return grp.messages;
  }
  if (!Array.isArray(ai.direct[roomId])) ai.direct[roomId] = [];
  return ai.direct[roomId];
}

function getRoomMeta(proj, roomId) {
  const ai = ensureAiChat(proj);
  const bots = getAllConnectedBots();
  if (roomId === "general") {
    return { id: "general", kind: "general", name: "Geral da Produção", iconHtml: svgIcon("globe", 15), roomObj: null };
  }
  const grp = ai.groups.find(g => g.id === roomId);
  if (grp) {
    const myName = store.session.name;
    let displayName = grp.name;
    if (grp.type === "dm" && Array.isArray(grp.members)) {
      const other = grp.members.find(m => m !== myName) || grp.members[0] || grp.name;
      displayName = other;
    }
    const iconHtml = grp.type === "dm"
      ? svgIcon("mail", 15)
      : (grp.password ? svgIcon("lock", 14) : svgIcon("messages", 15));
    return { id: grp.id, kind: grp.type === "dm" ? "dm" : "group", name: displayName, iconHtml, roomObj: grp };
  }
  const bot = bots.find(b => b.id === roomId);
  if (bot) {
    return { id: bot.id, kind: "bot", name: bot.name, iconHtml: svgIcon("bot", 15), roomObj: bot };
  }
  return { id: "general", kind: "general", name: "Geral da Produção", iconHtml: svgIcon("globe", 15), roomObj: null };
}

function findMessageAcrossAllRooms(proj, msgId) {
  const ai = ensureAiChat(proj);
  const gHit = ai.general.find(m => m.id === msgId);
  if (gHit) return { roomId: "general", roomName: "Geral da Produção", msg: gHit };

  for (const grp of ai.groups) {
    const hit = (grp.messages || []).find(m => m.id === msgId);
    if (hit) {
      const meta = getRoomMeta(proj, grp.id);
      return { roomId: grp.id, roomName: meta.name, msg: hit };
    }
  }
  for (const [botId, arr] of Object.entries(ai.direct || {})) {
    const hit = (arr || []).find(m => m.id === msgId);
    if (hit) {
      const meta = getRoomMeta(proj, botId);
      return { roomId: botId, roomName: meta.name, msg: hit };
    }
  }
  return null;
}

// ==================== PUBLIC DM OPENER (SHARED CONTRACT) ====================
export function openDirectMessageWith(targetName, ui, initialReply = null) {
  const proj = store.getActiveProject();
  if (!proj || !targetName) return;
  const ai = ensureAiChat(proj);
  const meName = store.session.name || "Produtor(a)";
  const cleanTarget = String(targetName).trim();
  if (!cleanTarget) return;

  const pair = [meName, cleanTarget].sort((a, b) => a.localeCompare(b));
  let dm = ai.groups.find(g =>
    g.type === "dm" &&
    Array.isArray(g.members) &&
    g.members.length === 2 &&
    g.members[0].toLowerCase() === pair[0].toLowerCase() &&
    g.members[1].toLowerCase() === pair[1].toLowerCase()
  );

  if (!dm) {
    dm = {
      id: "dm-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 4),
      name: `DM: ${pair[0]} ↔ ${pair[1]}`,
      type: "dm",
      password: "",
      admins: pair,
      members: pair,
      botConfigs: {},
      messages: []
    };
    ai.groups.push(dm);
    collab.send?.({ type: "ai-group-sync", group: dm });
  }

  sidebarTab = "chats";
  activeRoomId = dm.id;
  unlockedGroups.add(dm.id);
  multiSelect.mode = false;
  multiSelect.selectedMsgIds.clear();
  if (initialReply) {
    replyDraft = { ...initialReply };
  }

  store.state.activeModule = "ai";
  store.save(true);
  ui?.toast?.(`Chat privado aberto com ${cleanTarget}.`);
}

// ==================== FULL-APP SNAPSHOT & AGENT ACTIONS ====================
export function buildProjectSummary(proj) {
  if (!proj) return { empty: true, message: "Nenhum projeto ativo." };
  const tasks = proj.tasks || [];
  const done = tasks.filter(t => t.done || t.status === "done").length;
  const critical = tasks.filter(t => t.priority === "Crítica" && !t.done).map(t => `${t.id}: ${t.title}`);
  const ledger = proj.finance?.ledger || [];
  let rev = 0, exp = 0;
  ledger.forEach(x => { if (!x.valid) return; const p = x.amount * (x.splitEvent ?? 1); if (x.amount > 0) rev += p; else exp += p; });
  return {
    project: proj.name,
    type: proj.type,
    date: proj.date,
    city: proj.city,
    tasksTotal: tasks.length,
    tasksDone: done,
    criticalPending: critical.slice(0, 8),
    finance: { revenue: rev, expenses: exp, netBalance: rev + exp },
    crmCount: (proj.crm || []).length,
    upcomingEvents: (proj.calendar || []).slice(0, 5)
  };
}

function buildFullAppSnapshot(proj) {
  if (!proj) return { empty: true, projectsCount: store.state.projects?.length || 0 };
  const tasks = proj.tasks || [];
  const ledger = proj.finance?.ledger || [];
  let rev = 0, exp = 0;
  const pendingReimbursements = [];
  ledger.forEach(x => {
    if (x.valid === false) return;
    const val = Number(x.amount || 0) * (x.splitEvent ?? 1);
    if (val > 0) rev += val;
    else exp += val;
    if ((x.isReimbursement || (x.tags || []).includes("reembolso")) && !x.reimbursed && Number(x.amount) < 0) {
      pendingReimbursements.push({ id: x.id, desc: x.desc, paidBy: x.paidBy || x.payer, amount: Math.abs(Number(x.amount)) });
    }
  });

  return {
    projects: (store.state.projects || []).map(p => ({ id: p.id, name: p.name, type: p.type, date: p.date, active: p.id === proj.id })),
    activeProject: {
      id: proj.id,
      name: proj.name,
      type: proj.type,
      date: proj.date,
      city: proj.city
    },
    tasks: {
      total: tasks.length,
      done: tasks.filter(t => t.done || t.status === "done").length,
      items: tasks.slice(0, 25).map(t => ({
        id: t.id, title: t.title, status: t.status, priority: t.priority,
        owners: t.owners || [t.owner].filter(Boolean), due: t.dueDate || t.due, tags: t.tags || []
      }))
    },
    finance: {
      revenue: Number(rev.toFixed(2)),
      expenses: Number(exp.toFixed(2)),
      netBalance: Number((rev + exp).toFixed(2)),
      workbooks: (proj.finance?.workbooks || []).map(w => ({ id: w.id, name: w.name, sheets: (w.sheets || []).length })),
      pendingReimbursements: pendingReimbursements.slice(0, 10),
      recentEntries: ledger.slice(0, 15).map(f => ({ id: f.id, date: f.date, desc: f.desc, amount: f.amount, payer: f.paidBy || f.payer, tags: f.tags || [] }))
    },
    crm: (proj.crm || []).slice(0, 20).map(c => ({ id: c.id, name: c.name, category: c.category, status: c.status, phone: c.phone, email: c.email })),
    calendar: (proj.calendar || []).slice(0, 15).map(ev => ({ id: ev.id, date: ev.date, time: ev.time, title: ev.title, type: ev.type })),
    notes: (proj.notes || []).slice(0, 10).map(n => ({ id: n.id, title: n.title, category: n.category })),
    files: (proj.files || []).slice(0, 10).map(f => ({ id: f.id, name: f.name, type: f.type, url: f.url })),
    tags: (proj.customTags || []).slice(0, 20).map(t => t.name || t),
    team: (proj.team?.members || []).map(m => ({ name: m.name, role: m.role, bio: (m.bio || "").slice(0, 80) }))
  };
}

function logAgentAction(proj, action, summary, ok = true) {
  if (!proj) return;
  if (!Array.isArray(proj.agentActionLog)) proj.agentActionLog = [];
  proj.agentActionLog.unshift({
    id: "AGL-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 4),
    action,
    summary,
    ok,
    ts: new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
  });
  if (proj.agentActionLog.length > 50) proj.agentActionLog.length = 50;
}

const ACTION_ALIASES = {
  // CRM
  crm_add: "crm_add", add_crm: "crm_add", create_contact: "crm_add", add_contact: "crm_add", cadastrar_contato: "crm_add", criar_contato: "crm_add",
  crm_update: "crm_update", update_crm: "crm_update", update_contact: "crm_update", atualizar_contato: "crm_update", editar_contato: "crm_update",
  crm_delete: "crm_delete", delete_crm: "crm_delete", delete_contact: "crm_delete", remover_contato: "crm_delete", excluir_contato: "crm_delete",
  crm_bulk_add: "crm_bulk_add", bulk_add_crm: "crm_bulk_add", cadastrar_contatos: "crm_bulk_add", criar_contatos: "crm_bulk_add",
  crm_list: "crm_list", list_crm: "crm_list", listar_contatos: "crm_list",
  crm_add_interaction: "crm_add_interaction", add_interaction: "crm_add_interaction", registrar_interacao: "crm_add_interaction", nova_interacao: "crm_add_interaction",
  // Tasks
  task_add: "task_add", create_task: "task_add", add_task: "task_add", criar_tarefa: "task_add",
  task_update: "task_update", update_task: "task_update", atualizar_tarefa: "task_update",
  task_delete: "task_delete", delete_task: "task_delete", excluir_tarefa: "task_delete",
  task_move: "task_move", move_task: "task_move", mover_tarefa: "task_move",
  task_bulk_add: "task_bulk_add", bulk_add_tasks: "task_bulk_add", criar_tarefas: "task_bulk_add",
  complete_task: "complete_task", concluir_tarefa: "complete_task",
  list_tasks: "list_tasks", task_list: "list_tasks", listar_tarefas: "list_tasks",
  // Finance
  finance_add: "finance_add", add_finance: "finance_add", criar_lancamento: "finance_add",
  finance_update: "finance_update", update_finance: "finance_update", atualizar_lancamento: "finance_update",
  finance_delete: "finance_delete", delete_finance: "finance_delete", excluir_lancamento: "finance_delete",
  lot_add: "lot_add", add_lot: "lot_add", criar_lote: "lot_add",
  // Calendar
  calendar_add: "calendar_add", add_calendar: "calendar_add", create_event: "calendar_add", criar_evento: "calendar_add",
  calendar_delete: "calendar_delete", delete_calendar: "calendar_delete", delete_event: "calendar_delete", excluir_evento: "calendar_delete",
  // Notes, Files, Tags, Templates, Projects
  note_add: "note_add", add_note: "note_add", create_note: "note_add", criar_nota: "note_add",
  note_update: "note_update", update_note: "note_update", atualizar_nota: "note_update",
  file_add: "file_add", add_file: "file_add", criar_arquivo: "file_add",
  tag_add: "tag_add", add_tag: "tag_add", criar_tag: "tag_add",
  template_add: "template_add", add_template: "template_add", criar_template: "template_add",
  project_create: "project_create", create_project: "project_create", criar_projeto: "project_create",
  // Shotgun & Files
  shotgun_sync: "shotgun_sync", sync_shotgun: "shotgun_sync", importar_shotgun: "shotgun_sync",
  read_attachment: "read_attachment", ler_anexo: "read_attachment",
  read_local_file: "read_local_file", ler_arquivo_local: "read_local_file"
};

function normalizeActionName(raw) {
  const k = String(raw || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  return ACTION_ALIASES[k] || k;
}

function buildContactFromPayload(payload = {}) {
  const name = normalizeAgentText(payload.name || payload.nome || "").trim();
  if (!name) return null;
  return {
    id: "C" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    name,
    category: payload.category || payload.categoria || "Outro",
    status: payload.status || "Lead",
    company: payload.company || payload.empresa || "",
    rating: Number(payload.rating || payload.avaliacao || 5),
    email: String(payload.email || "").trim(),
    phone: String(payload.phone || payload.telefone || payload.whatsapp || "").trim(),
    notes: normalizeAgentText(payload.notes || payload.observacoes || payload.obs || ""),
    tags: Array.isArray(payload.tags) ? payload.tags : ["IA"],
    socials: {
      instagram: payload.instagram || payload.socials?.instagram || "",
      whatsapp: payload.whatsapp || payload.socials?.whatsapp || payload.phone || payload.telefone || "",
      website: payload.website || payload.site || payload.socials?.website || "",
      linkedin: payload.linkedin || payload.socials?.linkedin || "",
      spotify: payload.spotify || payload.socials?.spotify || ""
    },
    links: Array.isArray(payload.links) ? payload.links : []
  };
}

export function executeAgentAction(rawAction, payload = {}) {
  const action = normalizeActionName(rawAction);
  const proj = store.getActiveProject();
  if (action === "get_state") return { ok: true, activeProjectId: store.state.activeProjectId, projects: store.state.projects };
  if (action === "get_summary") return { ok: true, summary: buildProjectSummary(proj) };
  if (action === "get_full_snapshot") return { ok: true, snapshot: buildFullAppSnapshot(proj) };

  if (action === "project_create") {
    const name = normalizeAgentText(payload.name || payload.nome || "").trim();
    if (!name) return { ok: false, error: "Nome do projeto obrigatório." };
    const newProj = {
      id: "P" + Date.now().toString(36),
      name,
      type: payload.type || payload.tipo || "Evento",
      date: payload.date || payload.data || new Date().toISOString().slice(0, 10),
      city: payload.city || payload.cidade || "",
      partnerLabel: payload.partnerLabel || "Parceiro / Terceiro",
      tasks: [],
      finance: { ledger: [], lots: [], promoters: [], partnerSplit: { event: 100, partner: 0 }, categoryBudgets: {} },
      crm: [],
      calendar: [],
      notes: [],
      files: [],
      customTags: [],
      trash: [],
      agentActionLog: [],
      team: { activities: [], board: { nodes: [], edges: [] }, members: [] },
      aiChat: { general: [], direct: {}, groups: [], savedMsgIds: [], pinnedByRoom: {}, botConfigs: {} }
    };
    store.state.projects.unshift(newProj);
    store.state.activeProjectId = newProj.id;
    logAgentAction(newProj, action, `Criou projeto "${name}"`);
    store.save(true);
    return { ok: true, project: { id: newProj.id, name: newProj.name } };
  }

  if (action === "template_add") {
    const name = normalizeAgentText(payload.name || payload.nome || "").trim();
    if (!name) return { ok: false, error: "Nome do template obrigatório." };
    store.state.richTemplates = store.state.richTemplates || [];
    const slashRaw = String(payload.slash || name.toLowerCase().replace(/[^a-z0-9]+/g, "-")).replace(/^\/+/, "");
    const tpl = {
      id: "tpl-" + Date.now().toString(36),
      name,
      slash: "/" + slashRaw,
      category: payload.category || "Geral",
      html: normalizeAgentText(payload.html || payload.content || ""),
      updatedAt: new Date().toISOString().slice(0, 10)
    };
    store.state.richTemplates.unshift(tpl);
    if (proj) logAgentAction(proj, action, `Criou template ${tpl.slash} (${name})`);
    store.save(true);
    return { ok: true, template: tpl };
  }

  if (!proj) return { ok: false, error: "Nenhum projeto ativo." };

  // ---- CRM CRUD ----
  if (action === "crm_list") {
    return { ok: true, contacts: (proj.crm || []).map(c => ({ id: c.id, name: c.name, category: c.category, status: c.status, email: c.email, phone: c.phone })) };
  }
  if (action === "crm_add") {
    const c = buildContactFromPayload(payload);
    if (!c) return { ok: false, error: "Nome do contato obrigatório." };
    store.pushUndoSnapshot?.(`IA: criar contato "${c.name}"`);
    proj.crm = proj.crm || [];
    proj.crm.unshift(c);
    logAgentAction(proj, action, `Cadastrou contato "${c.name}" (${c.category})`);
    store.save(true);
    return { ok: true, contact: c };
  }
  if (action === "crm_bulk_add") {
    const list = Array.isArray(payload.contacts || payload.items || payload) ? (payload.contacts || payload.items || payload) : [];
    const created = [];
    if (!list.length) return { ok: false, error: "Lista de contatos vazia." };
    store.pushUndoSnapshot?.(`IA: cadastrar ${list.length} contatos`);
    proj.crm = proj.crm || [];
    for (const raw of list) {
      const c = buildContactFromPayload(raw);
      if (c) {
        proj.crm.unshift(c);
        created.push(c);
      }
    }
    logAgentAction(proj, action, `Cadastrou ${created.length} contato(s) no CRM`);
    store.save(true);
    return { ok: true, count: created.length, contacts: created };
  }
  if (action === "crm_update") {
    proj.crm = proj.crm || [];
    const target = proj.crm.find(c =>
      (payload.id && c.id === payload.id) ||
      (payload.name && c.name?.toLowerCase() === String(payload.name).toLowerCase()) ||
      (payload.email && c.email?.toLowerCase() === String(payload.email).toLowerCase())
    );
    if (!target) return { ok: false, error: "Contato não encontrado." };
    store.pushUndoSnapshot?.(`IA: atualizar contato "${target.name}"`);
    if (payload.newName || payload.nome) target.name = normalizeAgentText(payload.newName || payload.nome);
    if (payload.category || payload.categoria) target.category = payload.category || payload.categoria;
    if (payload.status) target.status = payload.status;
    if (payload.email !== undefined) target.email = payload.email;
    if (payload.phone !== undefined || payload.telefone !== undefined) target.phone = payload.phone ?? payload.telefone;
    if (payload.notes !== undefined || payload.observacoes !== undefined) target.notes = normalizeAgentText(payload.notes ?? payload.observacoes);
    if (Array.isArray(payload.tags)) target.tags = payload.tags;
    logAgentAction(proj, action, `Atualizou contato "${target.name}"`);
    store.save(true);
    return { ok: true, contact: target };
  }
  if (action === "crm_delete") {
    proj.crm = proj.crm || [];
    const target = proj.crm.find(c =>
      (payload.id && c.id === payload.id) ||
      (payload.name && c.name?.toLowerCase() === String(payload.name).toLowerCase())
    );
    if (!target) return { ok: false, error: "Contato não encontrado." };
    store.pushUndoSnapshot?.(`IA: remover contato "${target.name}"`);
    store.moveToTrash?.("crm", target, target.name);
    proj.crm = proj.crm.filter(c => c.id !== target.id);
    logAgentAction(proj, action, `Moveu contato "${target.name}" para Lixeira`);
    store.save(true);
    return { ok: true, deletedId: target.id };
  }
  if (action === "crm_add_interaction") {
    proj.crm = proj.crm || [];
    const target = proj.crm.find(c =>
      (payload.contactId && c.id === payload.contactId) ||
      (payload.id && c.id === payload.id) ||
      (payload.name && c.name?.toLowerCase() === String(payload.name).toLowerCase()) ||
      (payload.contactName && c.name?.toLowerCase() === String(payload.contactName).toLowerCase()) ||
      (payload.email && c.email?.toLowerCase() === String(payload.email).toLowerCase())
    );
    if (!target) return { ok: false, error: "Contato não encontrado para registrar interação." };
    const note = normalizeAgentText(payload.note || payload.nota || payload.summary || "").trim();
    if (!note) return { ok: false, error: "Descrição (note) da interação obrigatória." };
    store.pushUndoSnapshot?.(`IA: interação com "${target.name}"`);
    if (!Array.isArray(target.interactions)) target.interactions = [];
    const inter = {
      id: "INT-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 4),
      type: payload.type || payload.tipo || "Reunião",
      date: payload.date || payload.data || new Date().toISOString().slice(0, 10),
      note
    };
    target.interactions.unshift(inter);
    logAgentAction(proj, action, `Registrou ${inter.type} com "${target.name}"`);
    store.save(true);
    return { ok: true, contactId: target.id, interaction: inter };
  }

  // ---- TASKS CRUD ----
  if (action === "list_tasks") {
    return { ok: true, tasks: (proj.tasks || []).map(t => ({ id: t.id, title: t.title, priority: t.priority, status: t.status, done: t.done, owners: t.owners || [t.owner].filter(Boolean), due: t.due })) };
  }
  if (action === "task_add") {
    const title = normalizeAgentText(payload.title || payload.titulo || "").trim();
    if (!title) return { ok: false, error: "Título obrigatório." };
    store.pushUndoSnapshot?.(`IA: criar tarefa "${title}"`);
    const owners = Array.isArray(payload.owners) ? payload.owners : (payload.owner ? [payload.owner] : []);
    const now = Date.now();
    const st = payload.status || payload.column || "todo";
    const t = {
      id: nextSeqId(proj.tasks || [], "T"),
      title,
      phases: [payload.phase || payload.fase || "Geral"],
      phase: payload.phase || payload.fase || "Geral",
      group: "Agente IA",
      priority: payload.priority || payload.prioridade || "Média",
      status: st,
      column: st,
      done: st === "done",
      owners,
      owner: owners.join(", "),
      due: payload.dueDate || payload.due || "Contínuo",
      dueDate: payload.dueDate || "",
      tags: Array.isArray(payload.tags) ? payload.tags : ["IA"],
      notes: normalizeAgentText(payload.notes || payload.descricao || ""),
      expanded: false,
      subtasks: [],
      threads: [],
      createdAt: now,
      inProgressAt: now,
      doneAt: st === "done" ? now : null,
      columnHistory: [{ col: st, at: now }]
    };
    proj.tasks = proj.tasks || [];
    proj.tasks.unshift(t);
    logAgentAction(proj, action, `Criou tarefa ${t.id}: "${t.title}"`);
    store.save(true);
    return { ok: true, task: t };
  }
  if (action === "task_bulk_add") {
    const list = Array.isArray(payload.tasks || payload.items || payload) ? (payload.tasks || payload.items || payload) : [];
    if (!list.length) return { ok: false, error: "Lista de tarefas vazia." };
    store.pushUndoSnapshot?.(`IA: criar ${list.length} tarefas`);
    proj.tasks = proj.tasks || [];
    const created = [];
    for (const raw of list) {
      const title = normalizeAgentText(raw.title || raw.titulo || "").trim();
      if (!title) continue;
      const now = Date.now();
      const owners = Array.isArray(raw.owners) ? raw.owners : (raw.owner ? [raw.owner] : []);
      const st = raw.status || "todo";
      const t = {
        id: nextSeqId(proj.tasks, "T"),
        title,
        phases: [raw.phase || "Geral"],
        phase: raw.phase || "Geral",
        group: "Agente IA",
        priority: raw.priority || "Média",
        status: st,
        column: st,
        done: st === "done",
        owners,
        owner: owners.join(", "),
        due: raw.dueDate || raw.due || "Contínuo",
        dueDate: raw.dueDate || "",
        tags: Array.isArray(raw.tags) ? raw.tags : ["IA"],
        notes: normalizeAgentText(raw.notes || ""),
        expanded: false,
        subtasks: [],
        threads: [],
        createdAt: now,
        inProgressAt: now,
        doneAt: st === "done" ? now : null,
        columnHistory: [{ col: st, at: now }]
      };
      proj.tasks.unshift(t);
      created.push(t);
    }
    logAgentAction(proj, action, `Criou ${created.length} tarefa(s) em lote`);
    store.save(true);
    return { ok: true, count: created.length, tasks: created };
  }
  if (action === "task_update" || action === "task_move") {
    const t = (proj.tasks || []).find(x => x.id === payload.id || (payload.title && x.title?.toLowerCase() === String(payload.title).toLowerCase()));
    if (!t) return { ok: false, error: "Tarefa não encontrada." };
    store.pushUndoSnapshot?.(`IA: atualizar tarefa ${t.id}`);
    if (payload.newTitle) t.title = normalizeAgentText(payload.newTitle);
    else if (payload.title && payload.id) t.title = normalizeAgentText(payload.title);
    if (payload.priority) t.priority = payload.priority;
    const nextCol = payload.column || payload.status;
    if (nextCol) {
      t.status = nextCol;
      t.column = nextCol;
      t.done = nextCol === "done";
      if (t.done && !t.doneAt) t.doneAt = Date.now();
      t.columnHistory = t.columnHistory || [];
      t.columnHistory.push({ col: nextCol, at: Date.now() });
    }
    if (payload.notes !== undefined) t.notes = normalizeAgentText(payload.notes);
    logAgentAction(proj, action, `Atualizou tarefa ${t.id} (${t.status})`);
    store.save(true);
    return { ok: true, task: t };
  }
  if (action === "task_delete") {
    const t = (proj.tasks || []).find(x => x.id === payload.id || (payload.title && x.title?.toLowerCase() === String(payload.title).toLowerCase()));
    if (!t) return { ok: false, error: "Tarefa não encontrada." };
    store.pushUndoSnapshot?.(`IA: remover tarefa ${t.id}`);
    store.moveToTrash?.("task", t, `${t.id} — ${t.title}`);
    proj.tasks = proj.tasks.filter(x => x.id !== t.id);
    logAgentAction(proj, action, `Moveu tarefa ${t.id} para Lixeira`);
    store.save(true);
    return { ok: true, deletedId: t.id };
  }
  if (action === "complete_task") {
    const t = (proj.tasks || []).find(x => x.id === payload.id);
    if (!t) return { ok: false, error: "Tarefa não encontrada." };
    store.pushUndoSnapshot?.(`IA: concluir tarefa ${t.id}`);
    t.done = true;
    t.status = "done";
    t.column = "done";
    t.doneAt = Date.now();
    t.columnHistory = t.columnHistory || [];
    t.columnHistory.push({ col: "done", at: t.doneAt });
    store.aggregateThroughput?.();
    logAgentAction(proj, action, `Concluiu tarefa ${t.id}`);
    store.save(true);
    return { ok: true, id: t.id };
  }

  // ---- FINANCE CRUD & LOTS ----
  if (action === "finance_add") {
    const desc = normalizeAgentText(payload.desc || payload.descricao || payload.title || "").trim();
    const amount = Number(payload.amount ?? payload.valor);
    if (!desc || isNaN(amount)) return { ok: false, error: "Descrição e valor obrigatórios." };
    store.pushUndoSnapshot?.(`IA: lançamento "${desc}"`);
    proj.finance = proj.finance || { ledger: [] };
    proj.finance.ledger = proj.finance.ledger || [];
    const item = {
      id: nextSeqId(proj.finance.ledger, "F"),
      date: payload.date || payload.data || proj.date || new Date().toISOString().slice(0, 10),
      desc,
      category: payload.category || payload.categoria || "Geral",
      payer: payload.payer || payload.pagador || "Equipe",
      paidBy: payload.paidBy || payload.payer || "Equipe",
      ref: payload.ref || "Evento",
      valid: true,
      splitEvent: 1,
      splitPartner: 0,
      amount,
      payStatus: ["paid", "pending", "overdue"].includes(payload.payStatus) ? payload.payStatus : "paid",
      dueDate: payload.dueDate || payload.vencimento || "",
      isReimbursement: Boolean(payload.isReimbursement),
      reimbursed: false,
      notes: normalizeAgentText(payload.notes || ""),
      tags: Array.isArray(payload.tags) ? payload.tags : ["IA"]
    };
    proj.finance.ledger.unshift(item);
    logAgentAction(proj, action, `Lançou ${item.id}: "${desc}" (R$ ${amount.toFixed(2)})`);
    store.save(true);
    return { ok: true, entry: item };
  }
  if (action === "finance_update") {
    const item = (proj.finance?.ledger || []).find(f => f.id === payload.id);
    if (!item) return { ok: false, error: "Lançamento não encontrado." };
    store.pushUndoSnapshot?.(`IA: atualizar lançamento ${item.id}`);
    if (payload.desc) item.desc = normalizeAgentText(payload.desc);
    if (payload.amount !== undefined && !isNaN(Number(payload.amount))) item.amount = Number(payload.amount);
    if (payload.category) item.category = payload.category;
    if (payload.reimbursed !== undefined) item.reimbursed = Boolean(payload.reimbursed);
    if (["paid", "pending", "overdue"].includes(payload.payStatus)) item.payStatus = payload.payStatus;
    if (payload.dueDate !== undefined) item.dueDate = payload.dueDate;
    if (payload.notes !== undefined) item.notes = normalizeAgentText(payload.notes);
    logAgentAction(proj, action, `Atualizou lançamento ${item.id}`);
    store.save(true);
    return { ok: true, entry: item };
  }
  if (action === "finance_delete") {
    const item = (proj.finance?.ledger || []).find(f => f.id === payload.id);
    if (!item) return { ok: false, error: "Lançamento não encontrado." };
    store.pushUndoSnapshot?.(`IA: remover lançamento ${item.id}`);
    store.moveToTrash?.("finance", item, `${item.id} — ${item.desc}`);
    proj.finance.ledger = proj.finance.ledger.filter(f => f.id !== item.id);
    logAgentAction(proj, action, `Moveu lançamento ${item.id} para Lixeira`);
    store.save(true);
    return { ok: true, deletedId: item.id };
  }
  if (action === "lot_add") {
    const name = normalizeAgentText(payload.name || payload.nome || "").trim();
    if (!name) return { ok: false, error: "Nome do lote obrigatório." };
    store.pushUndoSnapshot?.(`IA: criar lote "${name}"`);
    proj.finance = proj.finance || { ledger: [], lots: [] };
    proj.finance.lots = proj.finance.lots || [];
    const lot = {
      id: "LOT" + Date.now().toString(36),
      name,
      price: Number(payload.price ?? payload.preco ?? 0),
      qty: Number(payload.qty ?? payload.quantidade ?? payload.total ?? 100),
      sold: Number(payload.sold ?? payload.vendidos ?? 0)
    };
    proj.finance.lots.push(lot);
    logAgentAction(proj, action, `Adicionou lote "${name}" (${lot.qty} un.)`);
    store.save(true);
    return { ok: true, lot };
  }

  // ---- CALENDAR, NOTES, FILES, TAGS ----
  if (action === "calendar_add") {
    const title = normalizeAgentText(payload.title || payload.titulo || "").trim();
    if (!title) return { ok: false, error: "Título do evento obrigatório." };
    store.pushUndoSnapshot?.(`IA: criar marco "${title}"`);
    proj.calendar = proj.calendar || [];
    const ev = {
      id: "EV" + Date.now().toString(36),
      title,
      date: payload.date || payload.data || proj.date || new Date().toISOString().slice(0, 10),
      time: payload.time || payload.hora || "10:00",
      type: payload.type || "Marco",
      notes: normalizeAgentText(payload.notes || ""),
      tags: Array.isArray(payload.tags) ? payload.tags : ["IA"]
    };
    proj.calendar.unshift(ev);
    logAgentAction(proj, action, `Criou marco "${title}" em ${ev.date}`);
    store.save(true);
    return { ok: true, event: ev };
  }
  if (action === "calendar_delete") {
    const ev = (proj.calendar || []).find(e => e.id === payload.id || (payload.title && e.title?.toLowerCase() === String(payload.title).toLowerCase()));
    if (!ev) return { ok: false, error: "Marco não encontrado." };
    store.pushUndoSnapshot?.(`IA: remover marco "${ev.title}"`);
    store.moveToTrash?.("calendar", ev, ev.title);
    proj.calendar = proj.calendar.filter(e => e.id !== ev.id);
    logAgentAction(proj, action, `Moveu marco "${ev.title}" para Lixeira`);
    store.save(true);
    return { ok: true, deletedId: ev.id };
  }
  if (action === "note_add") {
    store.pushUndoSnapshot?.(`IA: criar nota "${payload.title || "Nota da IA"}"`);
    proj.notes = proj.notes || [];
    const n = {
      id: "N" + Date.now().toString(36),
      title: normalizeAgentText(payload.title || payload.titulo || "Nota da IA"),
      category: payload.category || "Ata",
      pinned: Boolean(payload.pinned),
      updatedAt: new Date().toISOString().slice(0, 10),
      content: normalizeAgentText(payload.content || payload.conteudo || "")
    };
    proj.notes.unshift(n);
    logAgentAction(proj, action, `Criou anotação "${n.title}"`);
    store.save(true);
    return { ok: true, note: n };
  }
  if (action === "note_update") {
    const n = (proj.notes || []).find(x => x.id === payload.id || (payload.title && x.title?.toLowerCase() === String(payload.title).toLowerCase()));
    if (!n) return { ok: false, error: "Anotação não encontrada." };
    store.pushUndoSnapshot?.(`IA: atualizar nota "${n.title}"`);
    if (payload.newTitle) n.title = normalizeAgentText(payload.newTitle);
    if (payload.content !== undefined) n.content = normalizeAgentText(payload.content);
    n.updatedAt = new Date().toISOString().slice(0, 10);
    logAgentAction(proj, action, `Atualizou anotação "${n.title}"`);
    store.save(true);
    return { ok: true, note: n };
  }
  if (action === "file_add") {
    store.pushUndoSnapshot?.(`IA: adicionar arquivo "${payload.name || "Link"}"`);
    proj.files = proj.files || [];
    const f = {
      id: "FL" + Date.now().toString(36),
      name: normalizeAgentText(payload.name || payload.nome || "Link da IA"),
      type: payload.type || "Link",
      url: payload.url || "",
      localPath: payload.localPath || payload.path || "",
      source: payload.source || "Chat",
      desc: normalizeAgentText(payload.desc || payload.descricao || ""),
      tags: Array.isArray(payload.tags) ? payload.tags : ["IA"]
    };
    proj.files.unshift(f);
    logAgentAction(proj, action, `Adicionou arquivo "${f.name}"`);
    store.save(true);
    return { ok: true, file: f };
  }
  if (action === "tag_add") {
    const name = normalizeAgentText(payload.name || payload.nome || "").trim();
    if (!name) return { ok: false, error: "Nome da tag obrigatório." };
    proj.customTags = proj.customTags || [];
    if (!proj.customTags.some(t => (t.name || t).toLowerCase() === name.toLowerCase())) {
      proj.customTags.push({ name, type: payload.type || "tag", color: payload.color || "#a855f7" });
      logAgentAction(proj, action, `Criou tag #${name}`);
      store.save(true);
    }
    return { ok: true, tag: name };
  }
  if (action === "read_attachment") {
    const ai = ensureAiChat(proj);
    const targetName = String(payload.name || payload.filename || "").toLowerCase();
    const allMsgs = [...ai.general, ...ai.groups.flatMap(g => g.messages || []), ...Object.values(ai.direct || {}).flat()];
    for (let i = allMsgs.length - 1; i >= 0; i--) {
      const att = (allMsgs[i].attachments || []).find(a => !targetName || String(a.name || "").toLowerCase().includes(targetName));
      if (att) {
        return { ok: true, attachment: { name: att.name, path: att.path || "", size: att.size, textPreview: att.textPreview || "" } };
      }
    }
    return { ok: false, error: "Anexo não encontrado na conversa." };
  }

  return { ok: false, error: `Ação desconhecida: ${action}` };
}

function extractAgentActionsFromResponse(replyText, toolCalls = []) {
  const actions = [];
  const pushParsed = (obj) => {
    if (!obj || typeof obj !== "object") return;
    if (Array.isArray(obj.actions)) {
      obj.actions.forEach(pushParsed);
    } else if (obj.action) {
      actions.push({ action: obj.action, payload: obj.payload || obj.args || obj.data || {} });
    }
  };

  // 1. OpenAI tool_calls
  for (const tc of toolCalls || []) {
    const fn = tc?.function || tc;
    if (fn?.name) {
      let args = {};
      try { args = typeof fn.arguments === "string" ? JSON.parse(fn.arguments) : (fn.arguments || {}); } catch (_) {}
      actions.push({ action: fn.name, payload: args });
    }
  }

  // 2. Code blocks: ```stageos-action ...```, ```action ...```, ```json ...```
  const rx = /```(?:stageos-action|action|json)\s*([\s\S]*?)```/gi;
  for (const m of String(replyText || "").matchAll(rx)) {
    try {
      const parsed = JSON.parse(m[1].trim());
      if (Array.isArray(parsed)) parsed.forEach(pushParsed);
      else pushParsed(parsed);
    } catch (_) {}
  }

  return actions;
}

async function executeAgentActionAsync(rawAction, payload = {}) {
  const action = normalizeActionName(rawAction);
  const proj = store.getActiveProject();
  if (action === "read_local_file") {
    const filePath = String(payload.filePath || payload.path || "").trim();
    if (!filePath) return { ok: false, error: "Caminho do arquivo obrigatório." };
    if (!window.electronAPI?.readLocalFile) {
      return { ok: false, error: "Leitura de arquivo local disponível apenas no app Electron." };
    }
    try {
      const res = await window.electronAPI.readLocalFile(filePath);
      if (proj) logAgentAction(proj, action, `Leu arquivo local: ${filePath}`, Boolean(res?.ok));
      return res?.ok ? res : { ok: false, error: res?.error || "Falha ao ler arquivo." };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
  if (action === "shotgun_sync") {
    if (!proj) return { ok: false, error: "Nenhum projeto ativo." };
    const apiKey = payload.apiKey || store.state.settings?.shotgunApiKey || "";
    const orgId = payload.organizerId || store.state.settings?.shotgunOrganizerId || "";
    const eventId = payload.eventId || "";
    if (!apiKey || !orgId) return { ok: false, error: "Configure Shotgun API Key e Organizer ID em Configurações." };
    try {
      store.pushUndoSnapshot?.("IA: sincronizar Shotgun");
      const res = await syncShotgunToProject(proj, apiKey, orgId, eventId || undefined);
      logAgentAction(proj, action, `Sincronizou Shotgun (${res?.summary || "OK"})`, Boolean(res?.ok !== false));
      store.save(true);
      return { ok: true, result: res };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
  return executeAgentAction(action, payload);
}

// ==================== BOT POLICY & MENTION-ONLY TRIGGER LOGIC ====================
function checkMyBotPolicy(requesterPeerId, _requesterName, channelType) {
  const pol = store.state.settings.botPolicy || {};
  const isOwner = requesterPeerId === store.session.sessionId;
  if (pol.enabled === false) return { allowed: false, reason: "Bot pausado pelo dono." };
  if (isOwner) return { allowed: true, canExecuteActions: true };

  if (pol.accessMode === "owner_only") return { allowed: false, reason: `Apenas ${store.session.name} pode falar com este bot.` };
  if (pol.blockedPeers?.[requesterPeerId]) return { allowed: false, reason: `Você foi restringido de usar o bot de ${store.session.name}.` };
  if (pol.accessMode === "whitelist" && !pol.allowedPeers?.[requesterPeerId]) {
    return { allowed: false, reason: "Este bot está em modo lista permitida (Whitelist)." };
  }
  if (channelType !== "direct" && pol.allowOthersInGeneral === false) {
    return { allowed: false, reason: `${store.session.name} desativou respostas para outros usuários em grupos/geral.` };
  }
  if (channelType === "direct" && pol.allowOthersPrivate === false) {
    return { allowed: false, reason: `${store.session.name} desativou chat individual (1:1) com este bot.` };
  }

  const maxPm = Number(pol.maxMsgsPerMinute || 0);
  if (maxPm > 0) {
    const now = Date.now();
    const arr = (rateTracker.get(requesterPeerId) || []).filter(t => now - t < 60000);
    if (arr.length >= maxPm) {
      return { allowed: false, reason: `Limite de ${maxPm} msg/min atingido para este bot.` };
    }
    arr.push(now);
    rateTracker.set(requesterPeerId, arr);
  }

  return { allowed: true, canExecuteActions: Boolean(pol.allowOthersExecuteActions) };
}

function getEffectiveBotRoomRule(roomObj, roomId, myBot, activeProfile) {
  // Check group-level config first, then profile-level config, then default respondMode ("mention")
  const grpBotCfg = roomObj?.botConfigs?.[myBot.id];
  const profGrpCfg = activeProfile?.groups?.[roomId];

  const enabled = grpBotCfg?.enabled !== undefined
    ? grpBotCfg.enabled
    : (profGrpCfg?.enabled !== undefined ? profGrpCfg.enabled : true);

  let mode = grpBotCfg?.mode || profGrpCfg?.mode || "inherit";
  if (mode === "inherit") {
    mode = activeProfile?.respondMode || "mention";
  }
  return { enabled, mode };
}

function isBotExplicitlyMentioned(text, myBot) {
  const low = String(text || "").toLowerCase();
  const botName = String(myBot?.name || "").trim().toLowerCase();
  if (!botName) return false;
  return low.includes(`@${botName}`);
}

async function runLocalFallback(text, proj, canExecuteActions) {
  const low = text.toLowerCase();
  const sum = buildProjectSummary(proj);
  const mTask = text.match(/criar tarefa[:\s]+(.+)/i);
  if (mTask) {
    if (!canExecuteActions) return "🔒 Este bot não tem permissão para executar ações para usuários externos.";
    const res = executeAgentAction("create_task", { title: mTask[1].trim(), priority: "Alta" });
    return res.ok ? `✅ Tarefa criada: **${res.task.id} — ${res.task.title}**` : `Erro: ${res.error}`;
  }
  if (low.includes("resumo") || low.includes("saúde") || low.includes("status") || low.includes("financeiro")) {
    return `📊 **Resumo de "${sum.project}"**:\n- Tarefas: **${sum.tasksDone}/${sum.tasksTotal}** concluídas\n- Críticas pendentes: **${sum.criticalPending.length}**\n- Entradas: **R$ ${sum.finance.revenue.toFixed(2)}** | Gastos: **R$ ${sum.finance.expenses.toFixed(2)}** | Saldo: **R$ ${sum.finance.netBalance.toFixed(2)}**\n- Contatos CRM: **${sum.crmCount}**`;
  }
  return `Não consegui conectar ao endpoint configurado. Comandos locais:\n- **resumo** — diagnóstico do evento\n- **criar tarefa: <título>** — adiciona tarefa`;
}

async function callMyLocalLLM({ promptText, history, requesterName, canExecuteActions }) {
  const proj = store.getActiveProject();
  const s = store.state.settings;
  const activeProf = getActiveAgentProfile();
  const myBot = getAllConnectedBots()[0];
  const endpoint = s.aiEndpoint || "http://localhost:20128/api/v1/chat/completions";
  const model = activeProf?.model || s.aiModel || "combo1";

  let reply = "";
  let reasoning = "";

  try {
    const actionHint = canExecuteActions
      ? `CATÁLOGO DE AÇÕES EXECUTÁVEIS NO STAGE//OS:
Quando o usuário pedir para criar, editar, excluir, mover ou sincronizar qualquer item, responda explicando brevemente e inclua um bloco \`\`\`stageos-action\`\`\` (JSON válido) com \`{"action":"...","payload":{...}}\` ou \`{"actions":[...]}\`:
- CRM: crm_add, crm_bulk_add, crm_update, crm_delete, crm_list
  Exemplo crm_add: \`\`\`stageos-action\n{"action":"crm_add","payload":{"name":"DJ Sol","category":"Artista","status":"Confirmado","phone":"(11) 99999-0000","email":"sol@dj.com","notes":"Cachê R$ 3.500"}}\n\`\`\`
  Exemplo crm_bulk_add: \`\`\`stageos-action\n{"action":"crm_bulk_add","payload":{"contacts":[{"name":"Produtora Luz","category":"Fornecedor","status":"Em negociação","phone":"11988887777"}]}}\n\`\`\`
- Tarefas: task_add, task_bulk_add, task_update, task_move, task_delete, complete_task, list_tasks
- Financeiro: finance_add, finance_update, finance_delete, lot_add
- Calendário: calendar_add, calendar_delete
- Notas/Arquivos/Tags/Templates/Projetos: note_add, note_update, file_add, tag_add, template_add, project_create
- Shotgun & Arquivos Locais: shotgun_sync, read_attachment, read_local_file`
      : `Atenção: o solicitante (${requesterName}) NÃO tem permissão para executar ações automáticas no projeto; responda apenas com texto e análises.`;

    // Collect recent attachment previews & downloaded local paths from conversation
    const recentAttachments = [];
    for (const hm of history.slice(-10)) {
      for (const att of (hm.attachments || [])) {
        recentAttachments.push({
          name: att.name,
          path: att.path || "",
          size: att.size || 0,
          textPreview: String(att.textPreview || "").slice(0, 6000)
        });
      }
    }
    const attachmentsContext = (recentAttachments.length || downloadedFilePaths.length)
      ? `\n\nARQUIVOS ANEXADOS / BAIXADOS NA CONVERSA:\n${JSON.stringify({ attachments: recentAttachments.slice(-5), downloadedLocalFiles: downloadedFilePaths.slice(-8) })}`
      : "";

    const customInstructions = activeProf?.instructions || DEFAULT_STAGEOS_AGENT_PROFILE?.instructions || "";
    const snapshot = buildFullAppSnapshot(proj);
    const sysPrompt = `${customInstructions}\n\nIdentidade ativa: "@${myBot.name}" (dono: ${myBot.ownerName}).\nUsuário falando agora: ${requesterName}.\nResponda sempre no mesmo idioma utilizado por ${requesterName}.\n\nSnapshot ao vivo de todas as abas do STAGE//OS:\n${JSON.stringify(snapshot)}${attachmentsContext}\n\n${actionHint}`;

    const msgs = [
      { role: "system", content: sysPrompt },
      ...history.slice(-12).map(m => ({
        role: m.senderType === "bot" ? "assistant" : "user",
        content: m.senderType === "human"
          ? `[${m.authorName}]: ${m.content}${m.attachments?.length ? `\n[Anexos: ${m.attachments.map(a => a.name).join(", ")}]` : ""}`
          : m.content
      }))
    ];
    if (!history.length || history[history.length - 1].content !== promptText) {
      msgs.push({ role: "user", content: `[${requesterName}]: ${promptText}` });
    }

    const reqHeaders = {
      "Content-Type": "application/json",
      ...(s.aiApiKey ? { Authorization: `Bearer ${s.aiApiKey}` } : {})
    };

    let toolCalls = [];

    // Try SSE streaming first to capture real-time reasoning/thinking chunks, with clean JSON fallback
    let res = await fetch(endpoint, {
      method: "POST",
      headers: reqHeaders,
      body: JSON.stringify({ model, messages: msgs, stream: true })
    });

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    if (res.ok && res.body && contentType.includes("text/event-stream")) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let sseBuf = "";
      let streamedReply = "";
      let streamedReason = "";
      const tcMap = new Map();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
        const lines = sseBuf.split(/\r?\n/);
        sseBuf = lines.pop() || "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            const parsed = JSON.parse(payload);
            const delta = parsed?.choices?.[0]?.delta || parsed?.choices?.[0]?.message || {};
            const rChunk = delta.reasoning_content || delta.thinking || delta.reasoning || "";
            const cChunk = delta.content || "";
            if (rChunk) {
              streamedReason += rChunk;
              appendThinkingChunk(rChunk);
            }
            if (cChunk) {
              streamedReply += cChunk;
            }
            if (Array.isArray(delta.tool_calls)) {
              for (const tc of delta.tool_calls) {
                const idx = tc.index ?? 0;
                const prev = tcMap.get(idx) || { function: { name: "", arguments: "" } };
                if (tc.function?.name) prev.function.name += tc.function.name;
                if (tc.function?.arguments) prev.function.arguments += tc.function.arguments;
                tcMap.set(idx, prev);
              }
            }
          } catch (_) {}
        }
      }
      toolCalls = Array.from(tcMap.values());
      reply = normalizeAgentText(streamedReply || (toolCalls.length ? "Executando ações solicitadas..." : "Sem resposta do modelo."));
      reasoning = normalizeAgentText(streamedReason);
    } else {
      let data = null;
      if (!res.ok) {
        res = await fetch(endpoint, {
          method: "POST",
          headers: reqHeaders,
          body: JSON.stringify({ model, messages: msgs })
        });
      }
      data = await res.json();
      const msgObj = data?.choices?.[0]?.message || {};
      if (Array.isArray(msgObj.tool_calls)) toolCalls = msgObj.tool_calls;
      reply = normalizeAgentText(msgObj.content || data?.error?.message || (toolCalls.length ? "Executando ações solicitadas..." : "Sem resposta do modelo."));
      reasoning = normalizeAgentText(msgObj.reasoning_content || msgObj.thinking || msgObj.reasoning || "");
      if (reasoning) appendThinkingChunk(reasoning);
    }

    const thinkMatch = reply.match(/<think>([\s\S]*?)<\/think>/i);
    if (thinkMatch) {
      reasoning = (reasoning ? reasoning + "\n" : "") + thinkMatch[1].trim();
      reply = reply.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    }

    const parsedActions = extractAgentActionsFromResponse(reply, toolCalls);
    let pendingActions = null;
    if (parsedActions.length) {
      if (canExecuteActions) {
        if (s.chatPrefs?.confirmAgentActions) {
          pendingActions = parsedActions;
        } else {
          const executed = [];
          const failed = [];
          for (const cmd of parsedActions) {
            const execRes = await executeAgentActionAsync(cmd.action, cmd.payload || {});
            if (execRes?.ok) executed.push(cmd.action);
            else failed.push(`${cmd.action}: ${execRes?.error || "erro"}`);
          }
          if (executed.length) {
            reply += `\n\n✅ Ações executadas no STAGE//OS: **${executed.join(", ")}**.`;
          }
          if (failed.length) {
            reply += `\n\n⚠️ Falhas em ações: ${failed.join(" | ")}`;
          }
        }
      } else {
        reply += `\n\n🔒 Ação bloqueada pela política de permissões de ${myBot.ownerName}.`;
      }
    }
    return { reply, reasoning, pendingActions };
  } catch (err) {
    reply = `⚠️ Erro ao conectar em \`${endpoint}\` (${err.message}).\n\n` + await runLocalFallback(promptText, proj, canExecuteActions);
  }
  return { reply, reasoning, pendingActions: null };
}

function appendRoomMsg(proj, roomId, msg, broadcast = false, extraBroadcast = {}) {
  const ai = ensureAiChat(proj);
  const arr = getRoomMessages(ai, roomId);
  if (arr.some(x => x.id === msg.id)) return;
  arr.push(msg);
  if (arr.length > 200) arr.shift();
  store.save(false, true);
  if (broadcast) {
    if (roomId === "general") {
      collab.send?.({ type: "ai-general-msg", message: msg, ...extraBroadcast });
    } else {
      collab.send?.({ type: "ai-room-msg", roomId, message: msg, ...extraBroadcast });
    }
  }
  refreshIfActive();
}

async function runMyBotReply({ roomId, channelType, requesterPeerId, requesterName, promptText, replyToPeerId = null, replyToMsg = null }) {
  const proj = store.getActiveProject();
  if (!proj) return;
  const myBot = getAllConnectedBots()[0];
  const check = checkMyBotPolicy(requesterPeerId, requesterName, channelType);

  if (!check.allowed) {
    const deniedMsg = {
      id: "AIM-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      senderType: "system",
      authorId: myBot.id,
      authorName: myBot.name,
      ownerName: myBot.ownerName,
      color: "#f59e0b",
      content: `🔒 **${myBot.name}**: ${check.reason}`,
      ts: new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    };
    if (channelType === "direct") {
      if (replyToPeerId && replyToPeerId !== store.session.sessionId) {
        collab.send?.({ type: "ai-direct-res", targetPeerId: replyToPeerId, botId: myBot.id, message: deniedMsg });
      } else {
        appendRoomMsg(proj, myBot.id, deniedMsg, false);
      }
    } else {
      appendRoomMsg(proj, roomId, deniedMsg, true);
    }
    return;
  }

  thinkingBots.add(myBot.id);
  startThinkingLog(myBot.name);
  collab.send?.({ type: "ai-bot-typing", botId: myBot.id, botName: myBot.name, active: true });
  refreshIfActive();

  const ai = ensureAiChat(proj);
  const history = getRoomMessages(ai, channelType === "direct" ? myBot.id : roomId);
  const { reply, reasoning, pendingActions } = await callMyLocalLLM({
    promptText,
    history,
    requesterName,
    canExecuteActions: check.canExecuteActions
  });

  thinkingBots.delete(myBot.id);
  stopThinkingLog();
  collab.send?.({ type: "ai-bot-typing", botId: myBot.id, botName: myBot.name, active: false });

  const botMsg = {
    id: "AIM-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    senderType: "bot",
    authorId: myBot.id,
    authorName: myBot.name,
    ownerId: myBot.ownerId,
    ownerName: myBot.ownerName,
    color: myBot.ownerColor,
    content: reply,
    reasoning,
    pendingActions: pendingActions && pendingActions.length ? pendingActions : null,
    replyTo: replyToMsg ? { id: replyToMsg.id, sender: replyToMsg.authorName, snippet: String(replyToMsg.content || "").slice(0, 90), roomId } : null,
    ts: new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
  };

  if (channelType === "direct") {
    appendRoomMsg(proj, myBot.id, botMsg, false);
    if (replyToPeerId && replyToPeerId !== store.session.sessionId) {
      collab.send?.({ type: "ai-direct-res", targetPeerId: replyToPeerId, botId: myBot.id, message: botMsg });
    }
  } else {
    appendRoomMsg(proj, roomId, botMsg, true);
  }
  refreshIfActive();
}

// ==================== COLLAB EVENT HANDLER ====================
export function handleIncomingAiEvent(msg) {
  const proj = store.getActiveProject();
  if (!proj || !msg) return;
  const ai = ensureAiChat(proj);
  const myBot = getAllConnectedBots()[0];
  const activeProf = getActiveAgentProfile();

  if (msg.type === "bot-announce") {
    refreshIfActive();
  } else if (msg.type === "ai-bot-typing") {
    if (msg.active) thinkingBots.add(msg.botId);
    else thinkingBots.delete(msg.botId);
    refreshIfActive();
  } else if (msg.type === "ai-group-sync" && msg.group) {
    const idx = ai.groups.findIndex(g => g.id === msg.group.id);
    if (idx >= 0) ai.groups[idx] = { ...ai.groups[idx], ...msg.group };
    else ai.groups.push(msg.group);
    store.save(false, true);
    refreshIfActive();
  } else if (msg.type === "ai-pin-sync" && msg.roomId && Array.isArray(msg.pinnedIds)) {
    ai.pinnedByRoom[msg.roomId] = msg.pinnedIds;
    store.save(false, true);
    refreshIfActive();
  } else if ((msg.type === "ai-general-msg" || msg.type === "ai-room-msg") && msg.message) {
    const roomId = msg.type === "ai-general-msg" ? "general" : (msg.roomId || "general");
    const grpObj = roomId !== "general" ? ai.groups.find(g => g.id === roomId) : null;
    if (roomId !== "general" && !grpObj && msg.groupMeta) {
      ai.groups.push({ ...msg.groupMeta, messages: [] });
    }
    appendRoomMsg(proj, roomId, msg.message, false);
    if (msg.message.authorId !== store.session.sessionId && store.state.settings?.soundEnabled !== false) {
      window.stageUi?.playChime?.();
    }

    const contentRaw = msg.message.content || "";
    const txtLower = contentRaw.toLowerCase();
    const myNameLow = (store.session.name || "").toLowerCase();
    const prefs = store.state.settings.chatPrefs || {};
    const mentionedAll = /(^|\s)@all\b/i.test(contentRaw);
    const mentionedMe = Boolean(myNameLow) && txtLower.includes(`@${myNameLow}`);
    if (prefs.notifyMentions !== false && (mentionedAll || mentionedMe) && msg.message.authorId !== store.session.sessionId) {
      notifyMention(
        mentionedAll ? `@all em Mensagens por ${msg.message.authorName}` : `Menção em Mensagens por ${msg.message.authorName}`,
        contentRaw,
        { module: "ai" }
      );
    }

    if (msg.message.senderType === "human") {
      const targetRoomObj = ai.groups.find(g => g.id === roomId) || null;
      if (targetRoomObj?.type === "dm") return; // Bots don't auto-interrupt human 1:1 DMs unless explicitly mentioned? Keep clean!
      const rule = getEffectiveBotRoomRule(targetRoomObj, roomId, myBot, activeProf);
      if (!rule.enabled || rule.mode === "muted") return;

      const targetBotId = msg.targetBotId || "auto";
      const mentionedMe = isBotExplicitlyMentioned(msg.message.content, myBot);
      const shouldReply =
        targetBotId === myBot.id ||
        targetBotId === "all" ||
        mentionedMe ||
        (targetBotId === "auto" && rule.mode === "always");

      if (shouldReply) {
        runMyBotReply({
          roomId,
          channelType: roomId === "general" ? "general" : "group",
          requesterPeerId: msg.senderId,
          requesterName: msg.message.authorName,
          promptText: msg.message.content,
          replyToMsg: msg.message
        });
      }
    }
  } else if (msg.type === "ai-direct-req" && msg.targetBotId === myBot.id) {
    const userMsg = msg.message;
    if (userMsg) appendRoomMsg(proj, myBot.id, userMsg, false);
    runMyBotReply({
      roomId: myBot.id,
      channelType: "direct",
      requesterPeerId: msg.senderId,
      requesterName: userMsg?.authorName || "Colab",
      promptText: userMsg?.content || "",
      replyToPeerId: msg.senderId
    });
  } else if (msg.type === "ai-direct-res" && msg.targetPeerId === store.session.sessionId && msg.message) {
    appendRoomMsg(proj, msg.botId, msg.message, false);
    if (store.state.settings?.soundEnabled !== false) {
      window.stageUi?.playChime?.();
    }
  } else if (msg.type === "typing") {
    const key = msg.senderId || msg.user || "peer";
    if (key === store.session.sessionId) return;
    if (msg.active === false) {
      typingPeers.delete(key);
    } else {
      typingPeers.set(key, {
        roomId: msg.roomId || "general",
        user: msg.user || "Membro",
        expiresAt: Date.now() + 3500
      });
      setTimeout(() => {
        const cur = typingPeers.get(key);
        if (cur && cur.expiresAt <= Date.now()) {
          typingPeers.delete(key);
          updateTypingIndicatorDom();
        }
      }, 3600);
    }
    updateTypingIndicatorDom();
  } else if (msg.type === "ai-bulk-delete" && Array.isArray(msg.deletedIds)) {
    const deletedSet = new Set(msg.deletedIds);
    const roomId = msg.roomId || (msg.channel === "general" ? "general" : msg.botId);
    if (roomId === "general") {
      ai.general = ai.general.filter(m => !deletedSet.has(m.id));
    } else {
      const grp = ai.groups.find(g => g.id === roomId);
      if (grp) grp.messages = (grp.messages || []).filter(m => !deletedSet.has(m.id));
      else if (ai.direct[roomId]) ai.direct[roomId] = ai.direct[roomId].filter(m => !deletedSet.has(m.id));
    }
    store.save(false, true);
    refreshIfActive();
  } else if (msg.type === "reaction-change") {
    refreshIfActive();
  }
}

// ==================== STAR & PIN HELPERS ====================
function toggleSaveMessage(ai, msgId, ui) {
  const idx = ai.savedMsgIds.indexOf(msgId);
  if (idx >= 0) {
    ai.savedMsgIds.splice(idx, 1);
    ui?.toast?.("Mensagem removida dos favoritos.");
  } else {
    ai.savedMsgIds.unshift(msgId);
    ui?.toast?.("⭐ Mensagem salva nos favoritos!");
  }
  store.save(true, true);
}

function togglePinMessage(ai, roomId, msgId, ui) {
  ai.pinnedByRoom[roomId] = Array.isArray(ai.pinnedByRoom[roomId]) ? ai.pinnedByRoom[roomId] : [];
  const list = ai.pinnedByRoom[roomId];
  const idx = list.indexOf(msgId);
  if (idx >= 0) {
    list.splice(idx, 1);
    ui?.toast?.("Mensagem desafixada.");
  } else {
    list.unshift(msgId);
    ui?.toast?.("📌 Mensagem fixada no topo!");
  }
  store.save(true, true);
  collab.send?.({ type: "ai-pin-sync", roomId, pinnedIds: list });
}

// ==================== CREATE / EDIT GROUP & DM MODALS ====================
function openCreateGroupModal(proj, ui, appInfo, root) {
  const ai = ensureAiChat(proj);
  const bots = getAllConnectedBots();

  ui.openModal("Novo Grupo de Mensagens", `
    <div class="field"><label>Nome do Grupo</label><input type="text" id="ngName" placeholder="Ex: Técnica de Palco / Financeiro"></div>
    <div class="grid-2">
      <div class="field"><label>Senha do Grupo (opcional)</label><input type="text" id="ngPass" placeholder="Vazio = aberto"></div>
      <div class="field"><label>Admins (vírgula)</label><input type="text" id="ngAdmins" value="${esc(store.session.name)}"></div>
    </div>
    <div class="section-micro" style="margin-top:6px;"><span>AGENTES DE IA NO GRUPO</span></div>
    <div style="display:flex;flex-direction:column;gap:6px;">
      ${bots.map(b => `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 9px;border:1px solid var(--border);border-radius:8px;">
          <label style="display:flex;align-items:center;gap:7px;font-size:12.5px;cursor:pointer;">
            <input type="checkbox" data-ng-bot-en="${esc(b.id)}" checked>
            <span>🤖 ${esc(b.name)}</span>
          </label>
          <select data-ng-bot-mode="${esc(b.id)}" style="width:190px;font-size:11.5px;">
            <option value="mention" selected>Somente @menção (Padrão)</option>
            <option value="always">Responder sempre</option>
            <option value="muted">Silenciado</option>
          </select>
        </div>
      `).join("")}
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
      <button type="button" class="btn btn-ghost btn-sm" id="ngCancel">Cancelar</button>
      <button type="button" class="btn btn-neon btn-sm" id="ngSave">Criar Grupo</button>
    </div>
  `, (body) => {
    body.querySelector("#ngCancel").onclick = () => ui.closeModal();
    body.querySelector("#ngSave").onclick = () => {
      const name = body.querySelector("#ngName").value.trim();
      if (!name) return ui.toast("Informe o nome do grupo.");
      const botConfigs = {};
      bots.forEach(b => {
        const en = body.querySelector(`[data-ng-bot-en="${CSS.escape(b.id)}"]`)?.checked ?? true;
        const mode = body.querySelector(`[data-ng-bot-mode="${CSS.escape(b.id)}"]`)?.value || "mention";
        botConfigs[b.id] = { enabled: en, mode };
      });
      const grp = {
        id: "grp-" + Date.now().toString(36),
        name,
        type: "group",
        password: body.querySelector("#ngPass").value,
        admins: body.querySelector("#ngAdmins").value.split(",").map(x => x.trim()).filter(Boolean),
        members: [],
        botConfigs,
        messages: []
      };
      ai.groups.push(grp);
      unlockedGroups.add(grp.id);
      activeRoomId = grp.id;
      sidebarTab = "chats";
      store.save(true);
      collab.send?.({ type: "ai-group-sync", group: grp });
      ui.closeModal();
      ui.toast(`Grupo "${name}" criado!`);
      renderAiChat(root, ui, appInfo);
    };
  });
}

function openGroupSettingsModal(proj, grp, ui, appInfo, root) {
  const ai = ensureAiChat(proj);
  const bots = getAllConnectedBots();
  grp.botConfigs = grp.botConfigs || {};

  ui.openModal(`⚙ Configurar Grupo — ${grp.name}`, `
    <div class="field"><label>Nome do Grupo</label><input type="text" id="egName" value="${esc(grp.name)}"></div>
    <div class="field"><label>Senha do Grupo (vazio = aberto)</label><input type="text" id="egPass" value="${esc(grp.password || "")}"></div>
    <div class="section-micro" style="margin-top:6px;"><span>COMPORTAMENTO DOS AGENTES NESTE GRUPO</span></div>
    <div style="display:flex;flex-direction:column;gap:6px;">
      ${bots.map(b => {
        const cfg = grp.botConfigs[b.id] || { enabled: true, mode: "mention" };
        return `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 9px;border:1px solid var(--border);border-radius:8px;">
            <label style="display:flex;align-items:center;gap:7px;font-size:12.5px;cursor:pointer;">
              <input type="checkbox" data-eg-bot-en="${esc(b.id)}" ${cfg.enabled !== false ? "checked" : ""}>
              <span>🤖 ${esc(b.name)}</span>
            </label>
            <select data-eg-bot-mode="${esc(b.id)}" style="width:190px;font-size:11.5px;">
              <option value="inherit" ${cfg.mode === "inherit" ? "selected" : ""}>Seguir padrão do agente</option>
              <option value="mention" ${(!cfg.mode || cfg.mode === "mention") ? "selected" : ""}>Somente @menção</option>
              <option value="always" ${cfg.mode === "always" ? "selected" : ""}>Responder sempre</option>
              <option value="muted" ${cfg.mode === "muted" ? "selected" : ""}>Silenciado</option>
            </select>
          </div>
        `;
      }).join("")}
    </div>
    <div style="display:flex;justify-content:space-between;gap:8px;margin-top:12px;">
      <button type="button" class="btn btn-danger btn-sm" id="egDel">🗑 Excluir Grupo</button>
      <div style="display:flex;gap:8px;">
        <button type="button" class="btn btn-ghost btn-sm" id="egCancel">Cancelar</button>
        <button type="button" class="btn btn-neon btn-sm" id="egSave">Salvar</button>
      </div>
    </div>
  `, (body) => {
    body.querySelector("#egCancel").onclick = () => ui.closeModal();
    body.querySelector("#egDel").onclick = () => {
      ui.confirmModal("Excluir Grupo?", `Remover o grupo "${grp.name}" e todas as suas mensagens?`, () => {
        ai.groups = ai.groups.filter(g => g.id !== grp.id);
        activeRoomId = "general";
        store.save(true);
        ui.toast("Grupo excluído.");
        renderAiChat(root, ui, appInfo);
      });
    };
    body.querySelector("#egSave").onclick = () => {
      const nextName = body.querySelector("#egName").value.trim();
      if (nextName) grp.name = nextName;
      grp.password = body.querySelector("#egPass").value;
      bots.forEach(b => {
        const en = body.querySelector(`[data-eg-bot-en="${CSS.escape(b.id)}"]`)?.checked ?? true;
        const mode = body.querySelector(`[data-eg-bot-mode="${CSS.escape(b.id)}"]`)?.value || "mention";
        grp.botConfigs[b.id] = { enabled: en, mode };
      });
      store.save(true);
      collab.send?.({ type: "ai-group-sync", group: grp });
      ui.closeModal();
      ui.toast("Grupo atualizado!");
      renderAiChat(root, ui, appInfo);
    };
  });
}

function openNewDmModal(proj, ui) {
  const members = (proj.team?.members || []).map(m => m.name).filter(n => n && n !== store.session.name);
  const peers = Array.from(collab.peers.values()).map(p => p.user?.name).filter(Boolean);
  const suggestions = [...new Set([...peers, ...members])];

  ui.openModal("Nova Mensagem Privada (DM)", `
    <div class="field"><label>Nome do Colaborador</label><input type="text" id="dmTargetInp" placeholder="Digite o nome ou escolha abaixo"></div>
    ${suggestions.length ? `
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
        ${suggestions.map(n => `<button type="button" class="micro-btn" data-dmpick="${esc(n)}">👤 ${esc(n)}</button>`).join("")}
      </div>
    ` : ""}
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
      <button type="button" class="btn btn-ghost btn-sm" id="dmCancel">Cancelar</button>
      <button type="button" class="btn btn-neon btn-sm" id="dmOpen">Abrir DM</button>
    </div>
  `, (body) => {
    const inp = body.querySelector("#dmTargetInp");
    body.querySelectorAll("[data-dmpick]").forEach(b => { b.onclick = () => { inp.value = b.dataset.dmpick; }; });
    body.querySelector("#dmCancel").onclick = () => ui.closeModal();
    body.querySelector("#dmOpen").onclick = () => {
      const target = inp.value.trim();
      if (!target) return ui.toast("Informe o nome do colaborador.");
      ui.closeModal();
      openDirectMessageWith(target, ui);
    };
  });
}

export function canUserDeleteChatMessage(msg, proj, userId = store.session.sessionId, userName = store.session.name) {
  if (!msg) return false;
  if (msg.senderType === "human" && (msg.authorId === userId || (userName && msg.authorName === userName))) {
    return true;
  }
  if (msg.senderType === "bot" && msg.ownerId === userId) {
    return true;
  }
  const team = proj?.team;
  const members = Array.isArray(team?.members) ? team.members : [];
  const member = members.find(m =>
    (userId && (m.id === userId || m.peerId === userId)) ||
    (userName && (m.name === userName || m.id === userName))
  );
  if (member) {
    if (member.permOverrides && typeof member.permOverrides.canDeleteMessages === "boolean") {
      return member.permOverrides.canDeleteMessages;
    }
    const role = member.role || "member";
    if (team?.roles?.[role] && typeof team.roles[role].canDeleteMessages === "boolean") {
      return team.roles[role].canDeleteMessages;
    }
    return role === "admin" || role === "moderator";
  }
  if (typeof store.canDeleteMessage === "function") {
    return Boolean(store.canDeleteMessage(msg, userId));
  }
  return false;
}

export function filterDeletableMessages(messages, selectedIds, proj, userId = store.session.sessionId, userName = store.session.name) {
  const idSet = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  const deletableIds = [];
  const blockedIds = [];
  for (const m of (messages || [])) {
    if (!idSet.has(m.id)) continue;
    if (canUserDeleteChatMessage(m, proj, userId, userName)) deletableIds.push(m.id);
    else blockedIds.push(m.id);
  }
  return { deletableIds, blockedIds };
}

function getTypingLabelForRoom(roomId) {
  const now = Date.now();
  const names = [];
  for (const [k, info] of typingPeers.entries()) {
    if (info.expiresAt <= now) {
      typingPeers.delete(k);
      continue;
    }
    if (info.roomId === roomId && info.user && !names.includes(info.user)) {
      names.push(info.user);
    }
  }
  if (!names.length) return "";
  return names.length === 1
    ? `${names[0]} está digitando...`
    : `${names.slice(0, 2).join(", ")}${names.length > 2 ? ` e +${names.length - 2}` : ""} estão digitando...`;
}

function updateTypingIndicatorDom() {
  const el = document.getElementById("aiTypingIndicator");
  if (!el) return;
  const lbl = getTypingLabelForRoom(activeRoomId);
  el.textContent = lbl;
  el.style.display = lbl ? "flex" : "none";
}

function bulkDeleteMessages(root, ui, proj, roomId, appInfo) {
  if (multiSelect.selectedMsgIds.size === 0) return;
  const ai = ensureAiChat(proj);
  const roomMsgs = roomId === "general"
    ? ai.general
    : (ai.groups.find(g => g.id === roomId)?.messages || ai.direct[roomId] || []);

  const { deletableIds, blockedIds } = filterDeletableMessages(roomMsgs, multiSelect.selectedMsgIds, proj);
  if (deletableIds.length === 0) {
    ui.toast("Você não tem permissão para excluir as mensagens selecionadas.");
    return;
  }

  const skippedNote = blockedIds.length
    ? ` (${blockedIds.length} mensagem(ns) de outros usuários serão mantidas por falta de permissão.)`
    : "";

  ui.confirmModal(
    "Excluir mensagens selecionadas?",
    `Deseja excluir ${deletableIds.length} mensagem(ns) permitida(s)? Esta ação não pode ser desfeita.${skippedNote}`,
    () => {
      const deletableSet = new Set(deletableIds);
      if (roomId === "general") {
        ai.general = ai.general.filter(m => !deletableSet.has(m.id));
      } else {
        const grp = ai.groups.find(g => g.id === roomId);
        if (grp) grp.messages = (grp.messages || []).filter(m => !deletableSet.has(m.id));
        else if (ai.direct[roomId]) ai.direct[roomId] = ai.direct[roomId].filter(m => !deletableSet.has(m.id));
      }
      collab.send?.({ type: "ai-bulk-delete", roomId, channel: roomId === "general" ? "general" : "room", deletedIds: deletableIds });

      multiSelect.mode = false;
      multiSelect.selectedMsgIds.clear();
      store.save(true, true);
      ui.toast(`${deletableIds.length} mensagem(ns) excluída(s).${blockedIds.length ? ` (${blockedIds.length} ignorada(s) sem permissão)` : ""}`);
      renderAiChat(root, ui, appInfo);
    }
  );
}

// ==================== SIDEBAR SUBMENU RENDERERS ====================
function renderSidebarChatsHtml(proj, ai, bots) {
  const myName = store.session.name || "";
  const customGroups = ai.groups.filter(g => g.type !== "dm");
  const dms = ai.groups.filter(g => g.type === "dm" && (!g.members?.length || g.members.some(m => m.toLowerCase() === myName.toLowerCase())));

  return `
    <div style="display:flex;gap:6px;margin-bottom:6px;">
      <button type="button" class="btn btn-sm btn-neon" id="btnSideNewGrp" style="flex:1;padding:6px 8px;font-size:11.5px;">+ Grupo</button>
      <button type="button" class="btn btn-sm" id="btnSideNewDm" style="flex:1;padding:6px 8px;font-size:11.5px;">+ Nova DM</button>
    </div>

    <div class="section-micro"><span>GERAL</span></div>
    <button type="button" class="ai-agent-tab ${activeRoomId === "general" ? "active" : ""}" data-room="general">
      <div style="min-width:0;">
        <div style="font-weight:700;font-size:12.5px;display:flex;align-items:center;gap:6px;">${svgIcon("globe", 13)} Geral da Produção</div>
        <div style="font-size:10.5px;color:var(--muted);">Equipe + ${bots.length} agente(s)</div>
      </div>
      <span class="nav-pill">${ai.general.length}</span>
    </button>

    <div class="section-micro" style="margin-top:6px;"><span>GRUPOS (${customGroups.length})</span></div>
    ${customGroups.length ? customGroups.map(g => `
      <button type="button" class="ai-agent-tab ${activeRoomId === g.id ? "active" : ""}" data-room="${esc(g.id)}">
        <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;font-size:12.5px;display:flex;align-items:center;gap:6px;">
          ${g.password ? svgIcon("lock", 12) : svgIcon("messages", 12)} <span>${esc(g.name)}</span>
        </div>
        <span class="nav-pill">${(g.messages || []).length}</span>
      </button>
    `).join("") : `<div style="font-size:11px;color:var(--muted);padding:3px 6px;">Nenhum grupo criado.</div>`}

    <div class="section-micro" style="margin-top:6px;"><span>MENSAGENS PRIVADAS (${dms.length})</span></div>
    ${dms.length ? dms.map(d => {
      const other = (d.members || []).find(m => m.toLowerCase() !== myName.toLowerCase()) || d.name;
      return `
        <button type="button" class="ai-agent-tab ${activeRoomId === d.id ? "active" : ""}" data-room="${esc(d.id)}">
          <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;font-size:12.5px;display:flex;align-items:center;gap:6px;">
            ${svgIcon("mail", 12)} <span>${esc(other)}</span>
          </div>
          <span class="nav-pill">${(d.messages || []).length}</span>
        </button>
      `;
    }).join("") : `<div style="font-size:11px;color:var(--muted);padding:3px 6px;">Nenhuma conversa privada.</div>`}

    <div class="section-micro" style="margin-top:6px;"><span>AGENTES DE IA (${bots.length})</span></div>
    ${bots.map(b => {
      const locked = !b.isMine && (!b.enabled || b.accessMode === "owner_only" || !b.allowOthersPrivate);
      const count = (ai.direct[b.id] || []).length;
      return `
        <button type="button" class="ai-agent-tab ${activeRoomId === b.id ? "active" : ""}" data-room="${esc(b.id)}">
          <div style="min-width:0;">
            <div style="font-weight:600;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:5px;">
              <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${b.enabled ? b.ownerColor : "var(--muted)"};flex-shrink:0;"></span>
              ${svgIcon("bot", 13)} <span>${esc(b.name)}</span>
            </div>
            <div style="font-size:10px;color:var(--muted);display:flex;align-items:center;gap:4px;">
              <span>${b.isMine ? "Seu agente" : esc(b.ownerName)} • ${esc(b.model)}</span> ${locked ? svgIcon("lock", 10) : ""}
            </div>
          </div>
          <span class="nav-pill">${thinkingBots.has(b.id) ? "…" : count}</span>
        </button>
      `;
    }).join("")}
  `;
}

function renderSidebarSavedHtml(proj, ai) {
  const items = ai.savedMsgIds
    .map(id => findMessageAcrossAllRooms(proj, id))
    .filter(Boolean);

  return `
    <div class="section-micro"><span style="display:inline-flex;align-items:center;gap:5px;">${svgIcon("star", 12)} MENSAGENS SALVAS (${items.length})</span></div>
    ${items.length ? items.map(({ roomId, roomName, msg }) => `
      <div style="padding:8px 9px;border:1px solid var(--border);border-radius:9px;background:rgba(255,255,255,0.025);display:flex;flex-direction:column;gap:4px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:10.5px;">
          <span class="chip chip-cyan" style="font-size:9.5px;padding:1px 6px;">${esc(roomName)}</span>
          <span class="mono" style="color:var(--muted);">${esc(msg.ts || "")}</span>
        </div>
        <div style="font-size:11.5px;font-weight:700;color:${esc(msg.color || "var(--text)")};">${esc(msg.authorName || "Membro")}</div>
        <div style="font-size:11.5px;color:var(--muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">
          ${esc(String(msg.content || "").slice(0, 120))}
        </div>
        <div style="display:flex;justify-content:space-between;gap:6px;margin-top:3px;">
          <button type="button" class="btn btn-sm btn-neon" style="padding:3px 7px;font-size:10.5px;" data-saved-jump="${esc(msg.id)}" data-saved-room="${esc(roomId)}">Ir até msg ${svgIcon("external", 11)}</button>
          <button type="button" class="btn btn-sm btn-ghost" style="padding:3px 7px;font-size:10.5px;" data-saved-rm="${esc(msg.id)}" title="Remover dos favoritos">${svgIcon("close", 11)}</button>
        </div>
      </div>
    `).join("") : `<div style="font-size:12px;color:var(--muted);padding:10px 6px;">Clique no ícone de estrela em qualquer mensagem para salvá-la aqui.</div>`}
  `;
}

function renderSidebarPrefsHtml(s) {
  const cp = s.chatPrefs || { compact: false, notifyMentions: true };
  return `
    <div class="section-micro"><span style="display:inline-flex;align-items:center;gap:5px;">${svgIcon("sliders", 12)} PREFERÊNCIAS DO CHAT</span></div>
    <div style="display:flex;flex-direction:column;gap:8px;">
      <label class="hub-row" style="cursor:pointer;">
        <span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("brain", 13)} Exibir raciocínio IA</span>
        <input type="checkbox" id="spShowReason" ${s.aiShowReasoning !== false ? "checked" : ""}>
      </label>
      <label class="hub-row" style="cursor:pointer;">
        <span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("list", 13)} Modo compacto</span>
        <input type="checkbox" id="spCompact" ${cp.compact ? "checked" : ""}>
      </label>
      <label class="hub-row" style="cursor:pointer;">
        <span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("bell", 13)} Notificar @menções</span>
        <input type="checkbox" id="spNotify" ${cp.notifyMentions !== false ? "checked" : ""}>
      </label>
      <label class="hub-row" style="cursor:pointer;">
        <span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("shield", 13)} Confirmar ações do Agente</span>
        <input type="checkbox" id="spConfirmActions" ${cp.confirmAgentActions ? "checked" : ""}>
      </label>

      <div class="field" style="margin-top:4px;">
        <label>Endpoint IA</label>
        <input type="text" id="spEndpoint" value="${esc(s.aiEndpoint || "http://localhost:20128/api/v1/chat/completions")}" style="font-size:11.5px;">
      </div>
      <div class="field">
        <label>Modelo Padrão</label>
        <input type="text" id="spModel" value="${esc(s.aiModel || "combo1")}" style="font-size:11.5px;">
      </div>
      <button type="button" class="btn btn-sm btn-neon" id="spOpenAgentsSettings">${svgIcon("bot", 13)} Gerenciar Perfis de IA</button>
    </div>
  `;
}

function renderSidebarBotHtml(proj, s, pol, appInfo) {
  const profiles = Array.isArray(s.aiProfiles) && s.aiProfiles.length ? s.aiProfiles : [getActiveAgentProfile()];
  const activeProf = getActiveAgentProfile();
  const peers = Array.from(collab.peers.entries());
  const groups = [{ id: "general", name: "Geral da Produção" }, ...(proj.aiChat?.groups || []).filter(g => g.type !== "dm")];

  return `
    <div class="section-micro"><span style="display:inline-flex;align-items:center;gap:5px;">${svgIcon("bot", 12)} GERENCIAR MEU AGENTE</span></div>
    <div style="display:flex;flex-direction:column;gap:8px;font-size:12px;">
      <div class="field">
        <label>Perfil de Agente Ativo</label>
        <select id="sbAgentProfile" style="font-size:12px;">
          ${profiles.map(p => `<option value="${esc(p.id)}" ${p.id === activeProf.id ? "selected" : ""}>@${esc(p.name)} (${esc(p.model || "combo1")})</option>`).join("")}
        </select>
      </div>
      <div class="field">
        <label>Nome (@menção)</label>
        <input type="text" id="sbBotName" value="${esc(activeProf.name || "")}" placeholder="StageBot" style="font-size:12px;">
      </div>
      <div class="field">
        <label>Modo de Resposta Padrão</label>
        <select id="sbRespondMode" style="font-size:11.5px;">
          <option value="mention" ${activeProf.respondMode !== "always" ? "selected" : ""}>Somente @menção (Padrão)</option>
          <option value="always" ${activeProf.respondMode === "always" ? "selected" : ""}>Responder sempre</option>
        </select>
      </div>
      <div class="field">
        <label>Acesso de Outros Membros</label>
        <select id="sbAccessMode" style="font-size:11.5px;">
          <option value="all" ${(pol.accessMode || "all") === "all" ? "selected" : ""}>Todos na sala</option>
          <option value="whitelist" ${pol.accessMode === "whitelist" ? "selected" : ""}>Somente Whitelist</option>
          <option value="owner_only" ${pol.accessMode === "owner_only" ? "selected" : ""}>Somente eu</option>
        </select>
      </div>

      <label class="hub-row" style="cursor:pointer;"><span>Bot ativo na sala</span><input type="checkbox" id="sbEnabled" ${pol.enabled !== false ? "checked" : ""}></label>
      <label class="hub-row" style="cursor:pointer;"><span>Outros executam ações</span><input type="checkbox" id="sbAllowAct" ${pol.allowOthersExecuteActions ? "checked" : ""}></label>

      <div class="section-micro" style="margin-top:4px;"><span>GRUPOS (${groups.length})</span></div>
      ${groups.map(g => {
        const cfg = activeProf.groups?.[g.id] || { enabled: true, mode: "inherit" };
        return `
          <div class="hub-row" style="padding:5px 7px;">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;display:inline-flex;align-items:center;gap:5px;">${g.id === "general" ? svgIcon("globe", 12) : svgIcon("messages", 12)} ${esc(g.name)}</span>
            <input type="checkbox" data-sb-grp="${esc(g.id)}" ${cfg.enabled !== false ? "checked" : ""} title="Ativar agente neste grupo">
          </div>
        `;
      }).join("")}

      ${peers.length ? `
        <div class="section-micro" style="margin-top:4px;"><span>RESTRIÇÕES (${peers.length})</span></div>
        ${peers.map(([pid, p]) => `
          <div class="hub-row" style="padding:5px 7px;">
            <span style="font-size:11.5px;">${esc(p.user?.name || "Colab")}</span>
            <label style="font-size:10.5px;color:var(--danger);display:flex;align-items:center;gap:4px;">
              <input type="checkbox" data-pol-blk="${esc(pid)}" ${pol.blockedPeers?.[pid] ? "checked" : ""}> Bloq.
            </label>
          </div>
        `).join("")}
      ` : ""}

      <button type="button" class="btn btn-sm btn-neon" id="sbSaveBot">${svgIcon("save", 13)} Salvar &amp; Sincronizar</button>
      <div style="font-size:10.5px;color:var(--muted);line-height:1.4;">
        API Local: <span class="mono">${esc(appInfo?.agentApiUrl || "http://127.0.0.1:4789")}</span>
      </div>
    </div>
  `;
}

// ==================== MAIN RENDER ENTRY ====================
export function renderAiChat(root, ui, appInfo) {
  lastMountArgs = { root, ui, appInfo };
  const proj = store.getActiveProject();
  if (!proj) return;
  const ai = ensureAiChat(proj);
  const s = store.state.settings;
  if (!s.aiEndpoint) s.aiEndpoint = "http://localhost:20128/api/v1/chat/completions";
  if (!s.aiModel) s.aiModel = "combo1";
  if (s.aiShowReasoning === undefined) s.aiShowReasoning = true;
  if (!s.botPolicy) s.botPolicy = {};
  if (!s.chatPrefs) s.chatPrefs = { compact: false, notifyMentions: true };
  const pol = s.botPolicy;

  const bots = getAllConnectedBots();
  const myBot = bots[0];
  const activeProf = getActiveAgentProfile();

  // Validate activeRoomId still exists
  const roomMeta = getRoomMeta(proj, activeRoomId);
  activeRoomId = roomMeta.id;
  const isGeneral = roomMeta.kind === "general";
  const isGroup = roomMeta.kind === "group";
  const isDm = roomMeta.kind === "dm";
  const isBotDirect = roomMeta.kind === "bot";
  const grpObj = (isGroup || isDm) ? roomMeta.roomObj : null;
  const activeBot = isBotDirect ? roomMeta.roomObj : null;

  const isLocked = isGroup && grpObj?.password && !unlockedGroups.has(grpObj.id);
  const allRoomMsgs = getRoomMessages(ai, activeRoomId);

  const qLower = chatSearchQuery.trim().toLowerCase();
  const visibleMsgs = qLower
    ? allRoomMsgs.filter(m =>
        String(m.content || "").toLowerCase().includes(qLower) ||
        String(m.authorName || "").toLowerCase().includes(qLower)
      )
    : allRoomMsgs;

  const pinnedIds = (ai.pinnedByRoom[activeRoomId] || []).filter(id => allRoomMsgs.some(m => m.id === id));
  const pinIdx = pinnedIds.length ? ((pinCycleIndex.get(activeRoomId) || 0) % pinnedIds.length) : 0;
  const activePinnedMsg = pinnedIds.length ? allRoomMsgs.find(m => m.id === pinnedIds[pinIdx]) : null;

  const anyThinking = isBotDirect
    ? thinkingBots.has(activeBot?.id)
    : (!isDm && thinkingBots.size > 0);

  const selectedIdsArr = Array.from(multiSelect.selectedMsgIds);
  const singleSelectedMsg = selectedIdsArr.length === 1
    ? allRoomMsgs.find(m => m.id === selectedIdsArr[0])
    : null;

  const sidebarContentHtml =
    sidebarTab === "saved" ? renderSidebarSavedHtml(proj, ai)
    : sidebarTab === "prefs" ? renderSidebarPrefsHtml(s)
    : sidebarTab === "bot" ? renderSidebarBotHtml(proj, s, pol, appInfo)
    : renderSidebarChatsHtml(proj, ai, bots);

  root.innerHTML = `
    <div class="ai-hub-layout" id="aiHubLayout">
      <div class="card ai-sidebar" id="aiSidebar">
        <!-- 4 Submenus Segmented Bar (perfectly centered SVG icons) -->
        <div class="seg-control ai-sidebar-tabs" style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));width:100%;margin-bottom:8px;padding:3px;gap:3px;">
          <button type="button" class="seg-btn ${sidebarTab === "chats" ? "active" : ""}" data-stab="chats" style="display:grid;place-items:center;padding:6px 0;line-height:1;min-height:30px;" title="Chats, Grupos, DMs e Agentes">${svgIcon("messages", 15)}</button>
          <button type="button" class="seg-btn ${sidebarTab === "saved" ? "active" : ""}" data-stab="saved" style="display:grid;place-items:center;padding:6px 0;line-height:1;min-height:30px;" title="Mensagens Salvas (${ai.savedMsgIds.length})">${svgIcon("star", 15)}</button>
          <button type="button" class="seg-btn ${sidebarTab === "prefs" ? "active" : ""}" data-stab="prefs" style="display:grid;place-items:center;padding:6px 0;line-height:1;min-height:30px;" title="Preferências do Chat">${svgIcon("sliders", 15)}</button>
          <button type="button" class="seg-btn ${sidebarTab === "bot" ? "active" : ""}" data-stab="bot" style="display:grid;place-items:center;padding:6px 0;line-height:1;min-height:30px;" title="Gerenciar Meu Bot">${svgIcon("bot", 15)}</button>
        </div>

        <div style="display:flex;flex-direction:column;gap:5px;flex:1;overflow-y:auto;">
          ${sidebarContentHtml}
        </div>
      </div>

      <div class="ai-resize-handle" id="aiResizeHandle" title="Arraste horizontalmente para redimensionar o menu lateral"></div>

      <div class="card ai-chat-card ${s.chatPrefs.compact ? "compact-chat" : ""}" id="aiMainPanel">
        ${isLocked ? `
          <div style="margin:auto;text-align:center;max-width:340px;">
            <h3>🔒 Grupo Protegido por Senha</h3>
            <p style="font-size:12.5px;color:var(--muted);">Digite a senha do grupo <strong>${esc(grpObj.name)}</strong> para acessar.</p>
            <input type="password" id="grpUnlockPass" placeholder="Senha do grupo..." style="margin-bottom:10px;">
            <button type="button" class="btn btn-neon btn-sm" id="btnUnlockGrp">Desbloquear</button>
          </div>
        ` : `
          <!-- Chat Header + Real-Time Message Search -->
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding-bottom:8px;border-bottom:1px solid var(--border);margin-bottom:6px;flex-wrap:wrap;">
            <div style="min-width:0;">
              <strong style="font-size:15px;display:inline-flex;align-items:center;gap:7px;">${roomMeta.iconHtml} ${esc(roomMeta.name)}</strong>
              <div style="font-size:11px;color:var(--muted);">
                ${isGeneral
                  ? `Chame seu agente usando @${esc(myBot.name)} (padrão: somente @menção)`
                  : isGroup
                    ? `Grupo • ${allRoomMsgs.length} msg(s) • Use @${esc(myBot.name)} para acionar a IA`
                    : isDm
                      ? `Conversa Privada (1:1) com ${esc(roomMeta.name)}`
                      : `Agente 1:1 • Dono: ${esc(activeBot.ownerName)} • Modelo: ${esc(activeBot.model)}`}
              </div>
            </div>

            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <div style="position:relative;display:flex;align-items:center;">
                <span style="position:absolute;left:8px;color:var(--muted);display:inline-flex;pointer-events:none;">${svgIcon("search", 13)}</span>
                <input type="text" id="aiChatSearch" value="${esc(chatSearchQuery)}" placeholder="Buscar mensagens..."
                       style="width:185px;padding:5px 26px 5px 28px;font-size:12px;">
                ${chatSearchQuery ? `<button type="button" id="aiClearSearch" title="Limpar busca" style="position:absolute;right:5px;background:none;border:none;color:var(--muted);cursor:pointer;display:grid;place-items:center;padding:2px;">${svgIcon("close", 12)}</button>` : ""}
              </div>
              ${qLower ? `<span class="chip chip-cyan" style="font-size:10px;">${visibleMsgs.length} achada(s)</span>` : ""}
              <button type="button" class="btn btn-sm" id="btnGenerateAta" title="Gerar Ata / Resumo desta conversa e salvar como Anotação">${svgIcon("notes", 13)} Ata / Resumo</button>
              <button type="button" class="btn btn-sm" id="btnExportChatMd" title="Exportar conversa em Markdown (.md)">${svgIcon("download", 13)} .md</button>
              <button type="button" class="btn btn-sm ${auditDrawerOpen ? "btn-neon" : ""}" id="btnToggleAuditLog" title="Log de Auditoria das ações do Agente IA">${svgIcon("shield", 13)} Auditoria (${(proj.agentActionLog || []).length})</button>
              ${isGroup ? `<button type="button" class="btn btn-sm" id="btnGroupCfg" title="Configurações e Bots do Grupo">${svgIcon("settings", 13)} Grupo</button>` : ""}
              ${!multiSelect.mode ? `<button type="button" class="btn btn-sm" id="aiMultiSelectBtn" title="Selecionar mensagens">${svgIcon("check-circle", 13)} Selecionar</button>` : ""}
            </div>
          </div>

          <!-- Expandable Agent Action Audit Log Drawer -->
          ${auditDrawerOpen ? `
            <div class="agent-audit-drawer" id="agentAuditDrawer">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
                <strong style="font-size:12px;display:inline-flex;align-items:center;gap:5px;">${svgIcon("shield", 13)} Auditoria de Ações do Agente (${(proj.agentActionLog || []).length})</strong>
                <div style="display:flex;gap:6px;">
                  ${(proj.agentActionLog || []).length ? `<button type="button" class="btn btn-sm btn-ghost" id="btnExportAuditMd" style="padding:2px 7px;font-size:11px;" title="Exportar auditoria em Markdown">${svgIcon("download", 11)} .md</button>` : ""}
                  ${store.canUndo?.() ? `<button type="button" class="btn btn-sm btn-neon" id="btnAuditUndoLast" style="padding:2px 8px;font-size:11px;">${svgIcon("undo", 11)} Desfazer Última</button>` : ""}
                  <button type="button" class="btn btn-sm btn-ghost" id="btnCloseAuditLog" style="padding:2px 6px;">${svgIcon("close", 12)}</button>
                </div>
              </div>
              ${(proj.agentActionLog || []).length ? (proj.agentActionLog || []).slice(0, 10).map(item => `
                <div class="hub-row" style="padding:5px 8px;font-size:11.5px;">
                  <span style="display:inline-flex;align-items:center;gap:6px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                    <span class="chip ${item.ok ? "chip-cyan" : "chip-danger"}" style="font-size:9.5px;padding:1px 5px;">${esc(item.action)}</span>
                    <span>${esc(item.summary)}</span>
                  </span>
                  <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                    <span class="mono" style="font-size:10px;color:var(--muted);">${esc(item.ts)}</span>
                    ${store.canUndo?.() ? `<button type="button" class="btn btn-sm btn-ghost" data-audit-undo="1" style="padding:1px 6px;font-size:10.5px;" title="Desfazer">${svgIcon("undo", 11)}</button>` : ""}
                  </div>
                </div>
              `).join("") : `<div style="font-size:11.5px;color:var(--muted);">Nenhuma ação executada pelo agente ainda.</div>`}
            </div>
          ` : ""}

          <!-- Pinned Messages Bar -->
          ${activePinnedMsg ? `
            <div class="pinned-bar" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;margin-bottom:6px;border-radius:9px;background:rgba(0,240,181,0.08);border:1px solid rgba(0,240,181,0.32);font-size:12px;">
              <button type="button" id="btnJumpPinned" data-jump-msg="${esc(activePinnedMsg.id)}"
                      style="background:none;border:none;padding:0;color:var(--text);cursor:pointer;display:flex;align-items:center;gap:8px;min-width:0;flex:1;text-align:left;">
                <span style="color:var(--neon-cyan);font-weight:700;white-space:nowrap;display:inline-flex;align-items:center;gap:4px;">${svgIcon("pin", 12)} Fixada ${pinnedIds.length > 1 ? `(${pinIdx + 1}/${pinnedIds.length})` : ""}</span>
                <strong style="white-space:nowrap;">${esc(activePinnedMsg.authorName)}:</strong>
                <span style="color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(String(activePinnedMsg.content || "").slice(0, 100))}</span>
              </button>
              <div style="display:flex;gap:4px;flex-shrink:0;">
                ${pinnedIds.length > 1 ? `<button type="button" class="btn btn-sm btn-ghost" id="btnNextPin" style="padding:2px 6px;" title="Próxima mensagem fixada">${svgIcon("chevron-down", 12)}</button>` : ""}
                <button type="button" class="btn btn-sm btn-ghost" id="btnUnpinCurrent" style="padding:2px 6px;" title="Desafixar">${svgIcon("close", 12)}</button>
              </div>
            </div>
          ` : ""}

          <!-- Messages Feed -->
          <div class="ai-messages ${multiSelect.mode ? "multi-select-active" : ""}" id="aiMsgs">
            ${visibleMsgs.length ? visibleMsgs.map(m => {
              const isMineHuman = m.senderType === "human" && (m.authorId === store.session.sessionId || m.authorName === store.session.name);
              const canEditOrDel = isMineHuman || (m.senderType === "bot" && m.ownerId === store.session.sessionId);
              const cls = m.senderType === "system" ? "system-notice"
                : isMineHuman ? "user"
                : m.senderType === "bot" ? (m.ownerId === store.session.sessionId ? "assistant" : "bot-remote")
                : "assistant";
              const isSelected = multiSelect.selectedMsgIds.has(m.id);
              const isSaved = ai.savedMsgIds.includes(m.id);
              const isPinned = pinnedIds.includes(m.id);
              const reactionsHtml = renderReactionsHtml(m.id, store.getReactions(m.id), store.session.sessionId, "ai");

              return `
                <div class="ai-msg ${cls} ${isSelected ? "selected" : ""} ${qLower ? "search-hit" : ""}" data-msg-id="${esc(m.id)}">
                  ${multiSelect.mode ? `<input type="checkbox" class="msg-select-checkbox" data-msg-id="${esc(m.id)}" ${isSelected ? "checked" : ""}>` : ""}
                  ${m.senderType !== "system" ? `
                    <div class="msg-hover-tools">
                      <button type="button" class="msg-tool-btn" data-msg-copy="${esc(m.id)}" title="Copiar mensagem" style="display:grid;place-items:center;padding:0;line-height:1;">${svgIcon("copy", 13)}</button>
                      ${m.senderType === "bot" ? `<button type="button" class="msg-tool-btn" data-msg-regen="${esc(m.id)}" title="Re-gerar resposta" style="display:grid;place-items:center;padding:0;line-height:1;">${svgIcon("refresh", 13)}</button>` : ""}
                      <button type="button" class="msg-tool-btn" data-msg-reply="${esc(m.id)}" title="Responder aqui" style="display:grid;place-items:center;padding:0;line-height:1;">${svgIcon("reply", 13)}</button>
                      <button type="button" class="msg-tool-btn ${isSaved ? "active" : ""}" data-msg-star="${esc(m.id)}" title="${isSaved ? "Remover dos favoritos" : "Favoritar / Salvar"}" style="display:grid;place-items:center;padding:0;line-height:1;${isSaved ? "color:#f59e0b;" : ""}">${svgIcon("star", 13)}</button>
                      <button type="button" class="msg-tool-btn ${isPinned ? "active" : ""}" data-msg-pin="${esc(m.id)}" title="${isPinned ? "Desafixar" : "Fixar no topo"}" style="display:grid;place-items:center;padding:0;line-height:1;${isPinned ? "color:var(--neon-cyan);" : ""}">${svgIcon("pin", 13)}</button>
                      <button type="button" class="msg-tool-btn msg-reaction-btn" data-msg-reaction="${esc(m.id)}" title="Reagir com emoji" style="display:grid;place-items:center;padding:0;line-height:1;">${svgIcon("smile", 13)}</button>
                      <button type="button" class="msg-tool-btn msg-actions-btn" data-msg-actions="${esc(m.id)}" title="Mais opções" style="display:grid;place-items:center;padding:0;line-height:1;">${svgIcon("more", 13)}</button>
                    </div>
                    <div class="ai-msg-meta">
                      <strong style="color:${esc(m.color || "var(--neon-cyan)")};display:inline-flex;align-items:center;gap:5px;">
                        ${m.senderType === "bot" ? svgIcon("bot", 13) : svgIcon("user", 13)} ${esc(m.authorName)}
                        ${m.senderType === "bot" && m.ownerName ? `<span style="font-weight:400;color:var(--muted);">(de ${esc(m.ownerName)})</span>` : ""}
                        ${isSaved ? `<span title="Salva" style="color:#f59e0b;display:inline-flex;">${svgIcon("star", 11)}</span>` : ""}
                        ${isPinned ? `<span title="Fixada" style="color:var(--neon-cyan);display:inline-flex;">${svgIcon("pin", 11)}</span>` : ""}
                      </strong>
                      <span class="mono" style="color:var(--muted);font-size:10px;">${esc(m.ts || "")}</span>
                    </div>
                  ` : ""}

                  ${m.replyTo ? `
                    <button type="button" class="reply-quote-box" data-quote-jump="${esc(m.replyTo.id)}"
                            style="display:flex;flex-direction:column;align-items:flex-start;width:100%;text-align:left;padding:6px 9px;margin-bottom:6px;border:none;border-left:3px solid var(--neon-cyan);border-radius:6px;background:rgba(0,240,181,0.08);cursor:pointer;color:var(--text);">
                      <span style="font-size:10.5px;font-weight:700;color:var(--neon-cyan);">↩ ${esc(m.replyTo.sender || "Mensagem")}</span>
                      <span style="font-size:11.5px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;">${esc(m.replyTo.snippet || "")}</span>
                    </button>
                  ` : ""}

                  ${m.reasoning && s.aiShowReasoning ? `
                    <details class="ai-reasoning">
                      <summary style="display:inline-flex;align-items:center;gap:5px;">${svgIcon("brain", 13)} Raciocínio do modelo</summary>
                      <div>${esc(m.reasoning)}</div>
                    </details>
                  ` : ""}
                  <div class="ai-msg-body">${renderMarkdown(m.content)}</div>
                  ${Array.isArray(m.pendingActions) && m.pendingActions.length ? `
                    <div style="margin-top:8px;padding:8px 10px;border:1px solid rgba(0,240,181,0.35);border-radius:9px;background:rgba(0,240,181,0.07);display:flex;flex-direction:column;gap:6px;">
                      <div style="font-size:11.5px;font-weight:700;color:var(--neon-cyan);display:flex;align-items:center;gap:5px;">
                        ${svgIcon("shield", 13)} Aprovação necessária (${m.pendingActions.length} ação(ões)):
                      </div>
                      <div style="display:flex;flex-wrap:wrap;gap:4px;">
                        ${m.pendingActions.map(a => `<span class="chip chip-cyan" style="font-size:10px;">${esc(a.action)}</span>`).join("")}
                      </div>
                      <div style="display:flex;gap:6px;">
                        <button type="button" class="btn btn-sm btn-neon" data-approve-actions="${esc(m.id)}">${svgIcon("check", 12)} Aprovar e Executar</button>
                        <button type="button" class="btn btn-sm btn-ghost" data-reject-actions="${esc(m.id)}">${svgIcon("close", 12)} Rejeitar</button>
                      </div>
                    </div>
                  ` : ""}
                  ${Array.isArray(m.attachments) && m.attachments.length ? `
                    <div class="msg-attachments">
                      ${m.attachments.map((att, aIdx) => `
                        <div class="msg-attach-card">
                          ${att.dataUrl && String(att.mime || "").startsWith("image/")
                            ? `<img src="${esc(att.dataUrl)}" alt="${esc(att.name)}" style="max-width:220px;max-height:140px;border-radius:8px;object-fit:cover;display:block;margin-bottom:6px;">`
                            : ""}
                          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                            <div style="display:flex;align-items:center;gap:6px;min-width:0;">
                              ${svgIcon("files", 14)}
                              <strong style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(att.name)}</strong>
                              <span class="mono" style="font-size:10px;color:var(--muted);">${att.size ? `${Math.max(1, Math.round(att.size / 1024))} KB` : ""}</span>
                            </div>
                            <div style="display:flex;gap:4px;flex-wrap:wrap;">
                              <button type="button" class="btn btn-sm btn-ghost" style="padding:2px 6px;font-size:10.5px;" data-att-dl="${esc(m.id)}:${aIdx}" title="Baixar arquivo">${svgIcon("download", 11)} Baixar</button>
                              <button type="button" class="btn btn-sm btn-ghost" style="padding:2px 6px;font-size:10.5px;" data-att-savefile="${esc(m.id)}:${aIdx}" title="Salvar na aba Arquivos do Projeto">${svgIcon("folder", 11)} Salvar em Arquivos</button>
                              <button type="button" class="btn btn-sm btn-neon" style="padding:2px 6px;font-size:10.5px;" data-att-askbot="${esc(m.id)}:${aIdx}" title="Pedir ao Agente para ler/analisar este arquivo">${svgIcon("bot", 11)} Ler com IA</button>
                            </div>
                          </div>
                        </div>
                      `).join("")}
                    </div>
                  ` : ""}
                  ${reactionsHtml}
                </div>
              `;
            }).join("") : `
              <div style="margin:auto;text-align:center;color:var(--muted);max-width:420px;font-size:13px;">
                ${qLower
                  ? `Nenhuma mensagem encontrada para "<strong>${esc(chatSearchQuery)}</strong>".`
                  : `Nenhuma mensagem em <strong>${esc(roomMeta.name)}</strong> ainda. Comece a conversa!`}
              </div>
            `}
          </div>

          <!-- Multi-select / Single-select Action Bar -->
          ${multiSelect.mode ? `
            <div class="bulk-actions-bar" id="aiBulkActions" style="flex-wrap:wrap;gap:6px;">
              <span class="bulk-count">${multiSelect.selectedMsgIds.size} selecionada(s)</span>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                ${singleSelectedMsg ? `
                  <button type="button" class="btn btn-sm btn-neon" id="aiSelReplyHere">${svgIcon("reply", 13)} Responder aqui</button>
                  ${singleSelectedMsg.senderType === "human" && singleSelectedMsg.authorName !== store.session.name
                    ? `<button type="button" class="btn btn-sm" id="aiSelReplyDm">${svgIcon("mail", 13)} Responder no privado</button>` : ""}
                  <button type="button" class="btn btn-sm" id="aiSelStar">${svgIcon("star", 13)} ${ai.savedMsgIds.includes(singleSelectedMsg.id) ? "Desfavoritar" : "Favoritar"}</button>
                  <button type="button" class="btn btn-sm" id="aiSelPin">${svgIcon("pin", 13)} ${pinnedIds.includes(singleSelectedMsg.id) ? "Desafixar" : "Fixar"}</button>
                ` : ""}
                ${(() => {
                  const delCheck = filterDeletableMessages(allRoomMsgs, multiSelect.selectedMsgIds, proj);
                  const noPerm = multiSelect.selectedMsgIds.size > 0 && delCheck.deletableIds.length === 0;
                  return `<button type="button" class="btn btn-danger btn-sm" id="aiBulkDelete" ${delCheck.deletableIds.length === 0 ? "disabled" : ""} title="${noPerm ? "Sem permissão para excluir as mensagens selecionadas" : "Excluir mensagens permitidas"}">${svgIcon("trash", 13)} Excluir${delCheck.deletableIds.length ? ` (${delCheck.deletableIds.length})` : ""}</button>`;
                })()}
                <button type="button" class="btn btn-ghost btn-sm" id="aiCancelMulti">Cancelar</button>
              </div>
            </div>
          ` : ""}

          <div class="ai-loading-bar ${anyThinking ? "active" : ""}"><div class="ai-loading-fill"></div></div>
          ${anyThinking ? `
            <div class="ai-thinking-bar ${aiThinkingState.expanded ? "expanded" : ""}" id="aiThinkingBar">
              <button type="button" class="ai-thinking-toggle" id="btnToggleThinkingLog" title="Expandir/recolher log de pensamento da IA">
                <span class="ai-thinking-status">
                  <span class="ai-thinking-dot"></span>
                  <strong style="color:var(--neon-cyan);">${esc(aiThinkingState.botName || myBot.name)}:</strong>
                  <span id="aiThinkingPhrase">${esc(AI_THINKING_PHRASES[aiThinkingState.phraseIndex % AI_THINKING_PHRASES.length])}</span>
                </span>
                <span class="ai-thinking-chevron">${aiThinkingState.expanded ? "▾" : "▸"} Log</span>
              </button>
              <pre class="ai-thinking-log" id="aiThinkingLog" ${aiThinkingState.expanded ? "" : "hidden"}>${esc(aiThinkingState.streamReasoning.trim() || aiThinkingState.logLines.join("\n") || "Aguardando retorno do modelo...")}</pre>
            </div>
          ` : ""}

          ${(isGeneral || isGroup) ? `
            <div class="ai-target-strip">
              <span>Chamar agente:</span>
              <button type="button" class="micro-btn ${generalTargetBotId === "auto" ? "btn-neon" : ""}" data-gtgt="auto">Auto (@${esc(myBot.name)})</button>
              <button type="button" class="micro-btn ${generalTargetBotId === "all" ? "btn-neon" : ""}" data-gtgt="all">Todos</button>
              ${bots.map(b => `<button type="button" class="micro-btn ${generalTargetBotId === b.id ? "btn-neon" : ""}" data-gtgt="${esc(b.id)}" style="display:inline-flex;align-items:center;gap:4px;">${svgIcon("bot", 11)} ${esc(b.name)}</button>`).join("")}
            </div>
          ` : ""}

          <!-- Active Reply Compose Banner -->
          ${replyDraft ? `
            <div class="reply-quote-box" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;margin-bottom:6px;border-left:3px solid var(--neon-cyan);border-radius:7px;background:rgba(0,240,181,0.09);font-size:12px;">
              <div style="min-width:0;flex:1;">
                <strong style="color:var(--neon-cyan);font-size:11px;">↩ Respondendo a ${esc(replyDraft.sender)}</strong>
                <div style="color:var(--muted);font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(replyDraft.snippet)}</div>
              </div>
              <button type="button" class="btn btn-sm btn-ghost" id="btnCancelReply" style="padding:2px 6px;" title="Cancelar resposta">✕</button>
            </div>
          ` : ""}

          <!-- Pending Attachments Preview Strip -->
          ${pendingAttachments.length ? `
            <div class="chat-attach-strip" id="chatAttachStrip">
              ${pendingAttachments.map((att, idx) => `
                <span class="chat-attach-chip">
                  ${svgIcon("files", 12)}
                  <span style="max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(att.name)}</span>
                  <button type="button" data-rm-pending-att="${idx}" style="background:none;border:none;color:var(--muted);cursor:pointer;padding:0 2px;display:inline-grid;place-items:center;" title="Remover anexo">${svgIcon("close", 11)}</button>
                </span>
              `).join("")}
            </div>
          ` : ""}

          <!-- Quick Context Pills + Token Meter + Clear History -->
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:5px;flex-wrap:wrap;font-size:10.5px;color:var(--muted);">
            <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
              <button type="button" class="micro-btn" data-ctx-pill="finance" title="Inserir resumo financeiro no prompt">+ Financeiro</button>
              <button type="button" class="micro-btn" data-ctx-pill="overdue" title="Inserir tarefas atrasadas/críticas no prompt">+ Tarefas Atrasadas</button>
              <button type="button" class="micro-btn" data-ctx-pill="vip" title="Inserir contatos VIP/Confirmados no prompt">+ Contatos VIP</button>
              <button type="button" class="micro-btn" data-ctx-pill="ros" title="Inserir Run-of-Show / Agenda no prompt">+ Run-of-Show</button>
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <span class="mono" id="aiTokenMeter" title="Estimativa aproximada de tokens no histórico recente desta conversa">
                ~${Math.max(1, Math.round(allRoomMsgs.slice(-12).reduce((acc, m) => acc + String(m.content || "").length, 0) / 4))} tokens • ${allRoomMsgs.length} msg(s)
              </span>
              ${allRoomMsgs.length ? `<button type="button" class="btn btn-sm btn-ghost" id="btnClearChatHistory" style="padding:1px 7px;font-size:10.5px;" title="Limpar histórico visível desta conversa">${svgIcon("trash", 11)} Limpar histórico</button>` : ""}
            </div>
          </div>

          <!-- Live Typing Indicator -->
          ${(() => {
            const typingLbl = getTypingLabelForRoom(activeRoomId);
            return `<div id="aiTypingIndicator" style="display:${typingLbl ? "flex" : "none"};align-items:center;gap:6px;font-size:11px;color:var(--neon-cyan);padding:2px 4px 5px;font-style:italic;">${esc(typingLbl)}</div>`;
          })()}

          <!-- Composer with Upload, Slash Prompts & Full Emoji Picker -->
          <div class="ai-composer" style="position:relative;align-items:flex-end;">
            <button type="button" class="icon-btn" id="btnAttachFiles" title="Anexar arquivo local (ou arraste aqui)"
                    style="width:38px;height:38px;flex-shrink:0;display:grid;place-items:center;padding:0;line-height:1;">${svgIcon("upload", 16)}</button>
            <button type="button" class="icon-btn" id="btnSlashPrompts" title="Templates de prompts (/)"
                    style="width:34px;height:38px;flex-shrink:0;display:grid;place-items:center;padding:0;line-height:1;font-family:var(--font-mono);font-weight:700;font-size:14px;">/</button>
            <button type="button" class="icon-btn" id="btnComposerEmoji" title="Inserir emoji (catálogo completo)"
                    style="width:38px;height:38px;flex-shrink:0;display:grid;place-items:center;padding:0;line-height:1;">${svgIcon("smile", 18)}</button>
            <textarea id="aiPrompt" data-mentions="1" placeholder="${
              isBotDirect
                ? `Converse diretamente com ${esc(activeBot.name)} (use / para prompts rápidos)...`
                : isDm
                  ? `Mensagem privada para ${esc(roomMeta.name)}...`
                  : `Escreva em ${esc(roomMeta.name)} (use @${esc(myBot.name)} ou / para prompts)...`
            }" data-collab-id="ai-chat-input"></textarea>
            <button type="button" class="btn btn-neon" id="aiSend">${svgIcon("send", 14)} Enviar</button>
          </div>
        `}
      </div>
    </div>
    <div class="chat-v-resize-handle" id="aiVResizeHandle" title="Arraste verticalmente para ajustar a altura do chat"></div>
  `;

  bindPanelResize({
    handle: root.querySelector("#aiResizeHandle"),
    sidebar: root.querySelector("#aiSidebar"),
    container: root.querySelector("#aiHubLayout"),
    storageKey: "aiSidebarWidth",
    vHandle: root.querySelector("#aiVResizeHandle"),
    heightStorageKey: "aiChatHeight"
  });

  // ==================== SIDEBAR SUBMENU BINDINGS ====================
  root.querySelectorAll("[data-stab]").forEach(btn => {
    btn.onclick = () => {
      sidebarTab = btn.dataset.stab;
      renderAiChat(root, ui, appInfo);
    };
  });

  if (sidebarTab === "chats") {
    root.querySelector("#btnSideNewGrp")?.addEventListener("click", () => openCreateGroupModal(proj, ui, appInfo, root));
    root.querySelector("#btnSideNewDm")?.addEventListener("click", () => openNewDmModal(proj, ui));
    root.querySelectorAll("[data-room]").forEach(btn => {
      btn.onclick = () => {
        activeRoomId = btn.dataset.room;
        chatSearchQuery = "";
        replyDraft = null;
        multiSelect.mode = false;
        multiSelect.selectedMsgIds.clear();
        renderAiChat(root, ui, appInfo);
      };
    });
  } else if (sidebarTab === "saved") {
    root.querySelectorAll("[data-saved-jump]").forEach(btn => {
      btn.onclick = () => {
        activeRoomId = btn.dataset.savedRoom;
        pendingJumpMsgId = btn.dataset.savedJump;
        chatSearchQuery = "";
        renderAiChat(root, ui, appInfo);
      };
    });
    root.querySelectorAll("[data-saved-rm]").forEach(btn => {
      btn.onclick = () => {
        toggleSaveMessage(ai, btn.dataset.savedRm, ui);
        renderAiChat(root, ui, appInfo);
      };
    });
  } else if (sidebarTab === "prefs") {
    root.querySelector("#spShowReason")?.addEventListener("change", (e) => {
      s.aiShowReasoning = e.target.checked;
      store.save(false, true);
      renderAiChat(root, ui, appInfo);
    });
    root.querySelector("#spCompact")?.addEventListener("change", (e) => {
      s.chatPrefs.compact = e.target.checked;
      store.save(false, true);
      renderAiChat(root, ui, appInfo);
    });
    root.querySelector("#spNotify")?.addEventListener("change", (e) => {
      s.chatPrefs.notifyMentions = e.target.checked;
      store.save(false, true);
    });
    root.querySelector("#spConfirmActions")?.addEventListener("change", (e) => {
      s.chatPrefs.confirmAgentActions = e.target.checked;
      store.save(false, true);
      ui.toast(e.target.checked ? "Confirmação manual ativada para ações do Agente." : "Execução automática do Agente reativada.");
    });
    root.querySelector("#spEndpoint")?.addEventListener("input", (e) => {
      s.aiEndpoint = e.target.value.trim();
      store.save(false, true);
    });
    root.querySelector("#spModel")?.addEventListener("input", (e) => {
      s.aiModel = e.target.value.trim() || "combo1";
      store.save(false, true);
    });
    root.querySelector("#spOpenAgentsSettings")?.addEventListener("click", () => {
      window.navigateTo?.("settings", null, { settingsTab: "agentes" });
    });
  } else if (sidebarTab === "bot") {
    root.querySelector("#sbAgentProfile")?.addEventListener("change", (e) => {
      s.activeAiProfileId = e.target.value;
      const nextP = getActiveAgentProfile();
      s.aiModel = nextP.model || s.aiModel;
      pol.botName = nextP.name;
      pol.autoRespondGeneral = nextP.respondMode === "always";
      store.save(false, true);
      collab.broadcastBotInfo?.();
      renderAiChat(root, ui, appInfo);
    });
    root.querySelector("#sbSaveBot")?.addEventListener("click", () => {
      const nextName = root.querySelector("#sbBotName")?.value.trim() || "StageBot";
      const nextMode = root.querySelector("#sbRespondMode")?.value || "mention";
      activeProf.name = nextName;
      activeProf.respondMode = nextMode;
      activeProf.groups = activeProf.groups || {};
      root.querySelectorAll("[data-sb-grp]").forEach(chk => {
        const gid = chk.dataset.sbGrp;
        activeProf.groups[gid] = { ...(activeProf.groups[gid] || { mode: "inherit" }), enabled: chk.checked };
      });
      pol.botName = nextName;
      pol.accessMode = root.querySelector("#sbAccessMode")?.value || "all";
      pol.enabled = root.querySelector("#sbEnabled")?.checked ?? true;
      pol.allowOthersExecuteActions = root.querySelector("#sbAllowAct")?.checked ?? false;
      pol.autoRespondGeneral = nextMode === "always";
      store.save(false, true);
      collab.broadcastBotInfo?.();
      ui.toast(`Agente "@${nextName}" sincronizado!`);
      renderAiChat(root, ui, appInfo);
    });
    root.querySelectorAll("[data-pol-blk]").forEach(chk => {
      chk.onchange = () => {
        pol.blockedPeers = pol.blockedPeers || {};
        if (chk.checked) pol.blockedPeers[chk.dataset.polBlk] = true;
        else delete pol.blockedPeers[chk.dataset.polBlk];
        store.save(false, true);
        collab.broadcastBotInfo?.();
      };
    });
  }

  // ==================== PASSWORD LOCK HANDLER ====================
  if (isLocked) {
    root.querySelector("#btnUnlockGrp").onclick = () => {
      const val = root.querySelector("#grpUnlockPass").value;
      if (val === grpObj.password) {
        unlockedGroups.add(grpObj.id);
        renderAiChat(root, ui, appInfo);
      } else {
        ui.toast("Senha incorreta!");
      }
    };
    return;
  }

  // ==================== SCROLL & JUMP HIGHLIGHT ====================
  const msgsEl = root.querySelector("#aiMsgs");
  const scrollToAndHighlightMsg = (msgId) => {
    if (!msgsEl || !msgId) return;
    const target = msgsEl.querySelector(`[data-msg-id="${CSS.escape(msgId)}"]`);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.classList.add("collab-ping");
      setTimeout(() => target.classList.remove("collab-ping"), 1600);
    } else {
      ui.toast("Mensagem original não encontrada nesta conversa.");
    }
  };

  if (pendingJumpMsgId) {
    const jid = pendingJumpMsgId;
    pendingJumpMsgId = null;
    setTimeout(() => scrollToAndHighlightMsg(jid), 40);
  } else if (msgsEl && !qLower) {
    msgsEl.scrollTop = msgsEl.scrollHeight;
  }

  // ==================== HEADER & PIN HANDLERS ====================
  const searchInp = root.querySelector("#aiChatSearch");
  if (searchInp) {
    searchInp.oninput = (e) => {
      const pos = e.target.selectionStart;
      chatSearchQuery = e.target.value;
      renderAiChat(root, ui, appInfo);
      const nextInp = root.querySelector("#aiChatSearch");
      if (nextInp) {
        nextInp.focus();
        try { nextInp.setSelectionRange(pos, pos); } catch (_) {}
      }
    };
  }
  root.querySelector("#aiClearSearch")?.addEventListener("click", () => {
    chatSearchQuery = "";
    renderAiChat(root, ui, appInfo);
  });
  root.querySelector("#btnGroupCfg")?.addEventListener("click", () => {
    if (grpObj) openGroupSettingsModal(proj, grpObj, ui, appInfo, root);
  });

  root.querySelector("#btnJumpPinned")?.addEventListener("click", (e) => {
    scrollToAndHighlightMsg(e.currentTarget.dataset.jumpMsg);
  });
  root.querySelector("#btnNextPin")?.addEventListener("click", () => {
    pinCycleIndex.set(activeRoomId, (pinIdx + 1) % pinnedIds.length);
    renderAiChat(root, ui, appInfo);
  });
  root.querySelector("#btnUnpinCurrent")?.addEventListener("click", () => {
    if (activePinnedMsg) {
      togglePinMessage(ai, activeRoomId, activePinnedMsg.id, ui);
      renderAiChat(root, ui, appInfo);
    }
  });

  root.querySelectorAll("[data-gtgt]").forEach(btn => {
    btn.onclick = () => { generalTargetBotId = btn.dataset.gtgt; renderAiChat(root, ui, appInfo); };
  });

  // ==================== SELECTION & REPLY HANDLERS ====================
  root.querySelector("#aiMultiSelectBtn")?.addEventListener("click", () => {
    multiSelect.mode = true;
    renderAiChat(root, ui, appInfo);
  });
  root.querySelector("#aiBulkDelete")?.addEventListener("click", () => bulkDeleteMessages(root, ui, proj, activeRoomId, appInfo));
  root.querySelector("#aiCancelMulti")?.addEventListener("click", () => {
    multiSelect.mode = false;
    multiSelect.selectedMsgIds.clear();
    renderAiChat(root, ui, appInfo);
  });

  const startReplyHere = (msg) => {
    if (!msg) return;
    replyDraft = {
      id: msg.id,
      sender: msg.authorName || "Membro",
      snippet: String(msg.content || "").replace(/\s+/g, " ").trim().slice(0, 110),
      roomId: activeRoomId
    };
    multiSelect.mode = false;
    multiSelect.selectedMsgIds.clear();
    renderAiChat(root, ui, appInfo);
    root.querySelector("#aiPrompt")?.focus();
  };

  const startReplyPrivate = (msg) => {
    if (!msg || !msg.authorName) return;
    const draft = {
      id: msg.id,
      sender: msg.authorName,
      snippet: String(msg.content || "").replace(/\s+/g, " ").trim().slice(0, 110),
      roomId: activeRoomId
    };
    openDirectMessageWith(msg.authorName, ui, draft);
  };

  root.querySelector("#aiSelReplyHere")?.addEventListener("click", () => startReplyHere(singleSelectedMsg));
  root.querySelector("#aiSelReplyDm")?.addEventListener("click", () => startReplyPrivate(singleSelectedMsg));
  root.querySelector("#aiSelStar")?.addEventListener("click", () => {
    if (!singleSelectedMsg) return;
    toggleSaveMessage(ai, singleSelectedMsg.id, ui);
    multiSelect.mode = false;
    multiSelect.selectedMsgIds.clear();
    renderAiChat(root, ui, appInfo);
  });
  root.querySelector("#aiSelPin")?.addEventListener("click", () => {
    if (!singleSelectedMsg) return;
    togglePinMessage(ai, activeRoomId, singleSelectedMsg.id, ui);
    multiSelect.mode = false;
    multiSelect.selectedMsgIds.clear();
    renderAiChat(root, ui, appInfo);
  });

  root.querySelector("#btnCancelReply")?.addEventListener("click", () => {
    replyDraft = null;
    renderAiChat(root, ui, appInfo);
  });

  // Message click in multi-select mode
  root.querySelectorAll(".ai-msg[data-msg-id]").forEach(el => {
    el.onclick = (e) => {
      if (multiSelect.mode && !e.target.closest("input, button, a")) {
        const msgId = el.dataset.msgId;
        if (multiSelect.selectedMsgIds.has(msgId)) multiSelect.selectedMsgIds.delete(msgId);
        else multiSelect.selectedMsgIds.add(msgId);
        renderAiChat(root, ui, appInfo);
      }
    };
  });
  root.querySelectorAll(".msg-select-checkbox").forEach(chk => {
    chk.onchange = (e) => {
      e.stopPropagation();
      const msgId = chk.dataset.msgId;
      if (chk.checked) multiSelect.selectedMsgIds.add(msgId);
      else multiSelect.selectedMsgIds.delete(msgId);
      renderAiChat(root, ui, appInfo);
    };
  });

  // Quote jump
  root.querySelectorAll("[data-quote-jump]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      scrollToAndHighlightMsg(btn.dataset.quoteJump);
    };
  });

  // Message hover tools
  root.querySelector("#btnToggleThinkingLog")?.addEventListener("click", () => {
    aiThinkingState.expanded = !aiThinkingState.expanded;
    renderAiChat(root, ui, appInfo);
  });

  root.querySelectorAll("[data-msg-copy]").forEach(btn => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const msg = allRoomMsgs.find(m => m.id === btn.dataset.msgCopy);
      if (!msg) return;
      const textToCopy = String(msg.content || "");
      let ok = false;
      try {
        await navigator.clipboard.writeText(textToCopy);
        ok = true;
      } catch (_) {
        try {
          const ta = document.createElement("textarea");
          ta.value = textToCopy;
          ta.style.cssText = "position:fixed;opacity:0;";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
          ok = true;
        } catch (_) {}
      }
      if (ok) {
        const origHtml = btn.innerHTML;
        btn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--neon-cyan)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
        ui.toast("Mensagem copiada!");
        setTimeout(() => { if (document.body.contains(btn)) btn.innerHTML = origHtml; }, 1400);
      } else {
        ui.toast("Não foi possível copiar a mensagem.");
      }
    };
  });

  root.querySelectorAll("[data-msg-regen]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const idx = allRoomMsgs.findIndex(m => m.id === btn.dataset.msgRegen);
      if (idx < 0) return;
      let lastHuman = null;
      for (let i = idx - 1; i >= 0; i--) {
        if (allRoomMsgs[i].senderType === "human") { lastHuman = allRoomMsgs[i]; break; }
      }
      if (!lastHuman) return ui.toast("Nenhuma mensagem anterior do usuário encontrada para re-gerar.");
      runMyBotReply({
        roomId: activeRoomId,
        channelType: isBotDirect ? "direct" : (isGeneral ? "general" : "group"),
        requesterPeerId: store.session.sessionId,
        requesterName: lastHuman.authorName || store.session.name,
        promptText: lastHuman.content || "",
        replyToMsg: lastHuman
      });
    };
  });

  root.querySelectorAll("[data-approve-actions]").forEach(btn => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const msg = allRoomMsgs.find(m => m.id === btn.dataset.approveActions);
      if (!msg || !Array.isArray(msg.pendingActions)) return;
      const executed = [];
      for (const cmd of msg.pendingActions) {
        const r = await executeAgentActionAsync(cmd.action, cmd.payload || {});
        if (r?.ok) executed.push(cmd.action);
      }
      msg.pendingActions = null;
      msg.content += `\n\n✅ Ações aprovadas e executadas: **${executed.join(", ") || "nenhuma"}**.`;
      store.save(true, true);
      ui.toast(`Aprovadas ${executed.length} ação(ões)!`);
      renderAiChat(root, ui, appInfo);
    };
  });

  root.querySelectorAll("[data-reject-actions]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const msg = allRoomMsgs.find(m => m.id === btn.dataset.rejectActions);
      if (!msg) return;
      msg.pendingActions = null;
      msg.content += `\n\n✕ Ações sugeridas rejeitadas pelo usuário.`;
      store.save(true, true);
      ui.toast("Ações sugeridas rejeitadas.");
      renderAiChat(root, ui, appInfo);
    };
  });

  root.querySelectorAll("[data-msg-reply]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const msg = allRoomMsgs.find(m => m.id === btn.dataset.msgReply);
      startReplyHere(msg);
    };
  });
  root.querySelectorAll("[data-msg-star]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      toggleSaveMessage(ai, btn.dataset.msgStar, ui);
      renderAiChat(root, ui, appInfo);
    };
  });
  root.querySelectorAll("[data-msg-pin]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      togglePinMessage(ai, activeRoomId, btn.dataset.msgPin, ui);
      renderAiChat(root, ui, appInfo);
    };
  });
  root.querySelectorAll(".msg-reaction-btn").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      showEmojiPicker(btn, btn.dataset.msgReaction, () => renderAiChat(root, ui, appInfo));
    };
  });
  root.querySelectorAll(".ai-reaction-btn").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      store.toggleReaction(btn.dataset.msgId, btn.dataset.reaction, store.session.sessionId);
      renderAiChat(root, ui, appInfo);
    };
  });

  root.querySelectorAll(".msg-actions-btn").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const msgId = btn.dataset.msgActions;
      const msg = allRoomMsgs.find(m => m.id === msgId);
      if (!msg) return;
      const isMineHuman = msg.senderType === "human" && (msg.authorId === store.session.sessionId || msg.authorName === store.session.name);
      const canEditOrDel = isMineHuman || (msg.senderType === "bot" && msg.ownerId === store.session.sessionId);

      ui.openModal("Opções da Mensagem", `
        <div style="display:flex;flex-direction:column;gap:8px;">
          <button type="button" class="btn btn-sm btn-neon" id="actReplyHere">${svgIcon("reply", 13)} Responder aqui</button>
          ${msg.senderType === "human" && msg.authorName !== store.session.name
            ? `<button type="button" class="btn btn-sm" id="actReplyDm">${svgIcon("mail", 13)} Responder no privado (${esc(msg.authorName)})</button>` : ""}
          <button type="button" class="btn btn-sm" id="actStarMsg">${svgIcon("star", 13)} ${ai.savedMsgIds.includes(msgId) ? "Remover dos favoritos" : "Favoritar mensagem"}</button>
          <button type="button" class="btn btn-sm" id="actPinMsg">${svgIcon("pin", 13)} ${pinnedIds.includes(msgId) ? "Desafixar do topo" : "Fixar no topo"}</button>
          ${canEditOrDel ? `<button type="button" class="btn btn-sm" id="actEditMsg">${svgIcon("edit", 13)} Editar</button>` : ""}
          ${canEditOrDel ? `<button type="button" class="btn btn-sm btn-danger" id="actDelMsg">${svgIcon("trash", 13)} Excluir</button>` : ""}
          <button type="button" class="btn btn-sm btn-ghost" id="actCancelMsg">Cancelar</button>
        </div>
      `, (body) => {
        body.querySelector("#actCancelMsg").onclick = () => ui.closeModal();
        body.querySelector("#actReplyHere").onclick = () => { ui.closeModal(); startReplyHere(msg); };
        body.querySelector("#actReplyDm")?.addEventListener("click", () => { ui.closeModal(); startReplyPrivate(msg); });
        body.querySelector("#actStarMsg").onclick = () => { ui.closeModal(); toggleSaveMessage(ai, msgId, ui); renderAiChat(root, ui, appInfo); };
        body.querySelector("#actPinMsg").onclick = () => { ui.closeModal(); togglePinMessage(ai, activeRoomId, msgId, ui); renderAiChat(root, ui, appInfo); };
        body.querySelector("#actDelMsg")?.addEventListener("click", () => {
          const idx = allRoomMsgs.findIndex(m => m.id === msgId);
          if (idx >= 0) allRoomMsgs.splice(idx, 1);
          store.save(true, true);
          collab.send?.({ type: "ai-bulk-delete", roomId: activeRoomId, deletedIds: [msgId] });
          ui.toast("Mensagem excluída.");
          ui.closeModal();
          renderAiChat(root, ui, appInfo);
        });
        body.querySelector("#actEditMsg")?.addEventListener("click", () => {
          ui.closeModal();
          const inp = root.querySelector("#aiPrompt");
          inp.value = msg.content;
          inp.focus();
          inp.setAttribute("data-editing", msgId);
          ui.toast("Editando — envie novamente para salvar.");
        });
      });
    };
  });

  // ==================== QUICK CONTEXT PILLS & EXPORT AUDIT (.MD) ====================
  root.querySelector("#btnExportAuditMd")?.addEventListener("click", () => {
    const logs = proj.agentActionLog || [];
    if (!logs.length) return ui.toast("Nenhuma ação registrada na auditoria.");
    const lines = [
      `# Auditoria de Ações do Agente IA — ${proj.name || "STAGE//OS"}`,
      `_Exportado em ${new Date().toLocaleString("pt-BR")} • ${logs.length} ação(ões)_`,
      "",
      ...logs.map(l => `- **[${l.ts}]** \`${l.action}\` (${l.ok ? "OK" : "ERRO"}): ${l.summary}`)
    ];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" }));
    a.download = `stageos-auditoria-ia-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    ui.toast("Auditoria exportada em Markdown (.md)!");
  });

  root.querySelectorAll("[data-ctx-pill]").forEach(btn => {
    btn.onclick = () => {
      const kind = btn.dataset.ctxPill;
      const inp = root.querySelector("#aiPrompt");
      if (!inp) return;
      let snippet = "";
      if (kind === "finance") {
        const sum = buildProjectSummary(proj);
        snippet = `[Contexto Financeiro: Entradas R$ ${sum.finance.revenue.toFixed(2)} | Saídas R$ ${sum.finance.expenses.toFixed(2)} | Saldo R$ ${sum.finance.netBalance.toFixed(2)}] `;
      } else if (kind === "overdue") {
        const today = new Date().toISOString().slice(0, 10);
        const list = (proj.tasks || []).filter(t => !t.done && t.status !== "done" && (t.priority === "Crítica" || (t.dueDate && t.dueDate < today))).slice(0, 8);
        snippet = `[Tarefas Atrasadas/Críticas (${list.length}): ${list.map(t => `${t.id} ${t.title}`).join("; ") || "nenhuma"}] `;
      } else if (kind === "vip") {
        const vips = (proj.crm || []).filter(c => c.starred || c.status === "Confirmado").slice(0, 8);
        snippet = `[Contatos VIP/Confirmados (${vips.length}): ${vips.map(c => `${c.name} (${c.category})`).join("; ") || "nenhum"}] `;
      } else if (kind === "ros") {
        const evs = (proj.calendar || []).slice(0, 8);
        snippet = `[Run-of-Show / Agenda (${evs.length}): ${evs.map(e => `${e.date || ""} ${e.time || ""} ${e.title}`).join("; ") || "vazio"}] `;
      }
      inp.value = (inp.value ? inp.value + "\n" : "") + snippet;
      inp.focus();
    };
  });

  // ==================== CLEAR HISTORY ====================
  root.querySelector("#btnClearChatHistory")?.addEventListener("click", () => {
    ui.confirmModal("Limpar Histórico desta Conversa?", `Remover todas as ${allRoomMsgs.length} mensagem(ns) visíveis de "${roomMeta.name}"?`, () => {
      allRoomMsgs.length = 0;
      store.save(true, true);
      ui.toast("Histórico da conversa limpo.");
      renderAiChat(root, ui, appInfo);
    });
  });

  // ==================== GENERATE ATA / SUMMARY & EXPORT CHAT (.MD) ====================
  root.querySelector("#btnExportChatMd")?.addEventListener("click", () => {
    const today = new Date().toISOString().slice(0, 10);
    const lines = [
      `# ${roomMeta.name} — ${proj.name || "STAGE//OS"}`,
      `_Exportado em ${new Date().toLocaleString("pt-BR")} • ${allRoomMsgs.length} mensagem(ns)_`,
      ""
    ];
    allRoomMsgs.forEach(m => {
      lines.push(`### ${m.authorName || "Membro"} (${m.ts || ""})`);
      if (m.replyTo) lines.push(`> ↩ **${m.replyTo.sender}**: ${m.replyTo.snippet}`);
      lines.push(String(m.content || ""));
      if (m.attachments?.length) {
        lines.push(`_Anexos: ${m.attachments.map(a => a.name).join(", ")}_`);
      }
      lines.push("");
    });
    const md = lines.join("\n");
    const slug = String(roomMeta.name || "chat").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "chat";
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([md], { type: "text/markdown;charset=utf-8" }));
    a.download = `stageos-chat-${slug}-${today}.md`;
    a.click();
    ui.toast("Conversa exportada em Markdown (.md)!");
  });

  root.querySelector("#btnGenerateAta")?.addEventListener("click", () => {
    const recent = allRoomMsgs.slice(-30);
    if (!recent.length) return ui.toast("Não há mensagens suficientes nesta conversa para gerar uma Ata.");
    const participants = [...new Set(recent.map(m => m.authorName).filter(Boolean))];
    const today = new Date().toISOString().slice(0, 10);
    const defaultTitle = `Ata — ${roomMeta.name} (${today})`;
    const bulletItems = recent
      .filter(m => m.senderType !== "system" && String(m.content || "").trim())
      .map(m => `<li><strong>${esc(m.authorName)}</strong> <span style="opacity:0.7;">(${esc(m.ts || "")})</span>: ${esc(String(m.content || "").replace(/\s+/g, " ").slice(0, 220))}</li>`)
      .join("");
    const ataHtml = `<h3>Ata de Conversa — ${esc(roomMeta.name)}</h3><p><strong>Projeto:</strong> ${esc(proj.name || "")} • <strong>Data:</strong> ${esc(today)}<br><strong>Participantes:</strong> ${esc(participants.join(", "))}</p><h4>Principais Pontos (${recent.length} mensagens)</h4><ul>${bulletItems}</ul>`;

    ui.openModal("Gerar Ata / Resumo da Conversa", `
      <div class="field" style="margin-bottom:8px;">
        <label>Título da Anotação</label>
        <input type="text" id="ataTitleInp" value="${esc(defaultTitle)}">
      </div>
      <div class="field" style="margin-bottom:10px;">
        <label>Prévia da Ata (editável)</label>
        <textarea id="ataContentInp" rows="10" style="font-family:var(--font-mono);font-size:12px;">${esc(ataHtml)}</textarea>
      </div>
      <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <button type="button" class="btn btn-sm" id="ataAskAgent">${svgIcon("bot", 13)} Pedir Resumo ao Agente IA</button>
        <div style="display:flex;gap:8px;">
          <button type="button" class="btn btn-sm btn-ghost" id="ataCancel">Cancelar</button>
          <button type="button" class="btn btn-sm btn-neon" id="ataSaveNote">${svgIcon("save", 13)} Salvar como Anotação</button>
        </div>
      </div>
    `, (body) => {
      body.querySelector("#ataCancel").onclick = () => ui.closeModal();
      body.querySelector("#ataSaveNote").onclick = () => {
        const title = body.querySelector("#ataTitleInp").value.trim() || defaultTitle;
        const content = body.querySelector("#ataContentInp").value;
        proj.notes = proj.notes || [];
        const newNote = {
          id: "N" + Date.now().toString(36),
          title,
          category: "Ata",
          pinned: false,
          updatedAt: today,
          content
        };
        proj.notes.unshift(newNote);
        store.save(true);
        ui.closeModal();
        ui.toast(`Ata "${title}" salva em Anotações!`);
      };
      body.querySelector("#ataAskAgent").onclick = () => {
        ui.closeModal();
        const inp = root.querySelector("#aiPrompt");
        if (inp) {
          inp.value = `@${myBot.name} gere uma ata executiva estruturada das últimas mensagens desta conversa (decisões, responsáveis e próximos passos) e salve automaticamente com note_add.`;
          inp.focus();
        }
      };
    });
  });

  // ==================== AUDIT LOG, ATTACHMENTS & SLASH PROMPTS ====================
  root.querySelector("#btnToggleAuditLog")?.addEventListener("click", () => {
    auditDrawerOpen = !auditDrawerOpen;
    renderAiChat(root, ui, appInfo);
  });
  root.querySelector("#btnCloseAuditLog")?.addEventListener("click", () => {
    auditDrawerOpen = false;
    renderAiChat(root, ui, appInfo);
  });
  const doAuditUndo = () => {
    const res = store.undo?.();
    if (res?.ok) {
      ui.toast(`Desfeito: ${res.label || "última ação"}`);
      renderAiChat(root, ui, appInfo);
    } else {
      ui.toast("Nada para desfazer.");
    }
  };
  root.querySelector("#btnAuditUndoLast")?.addEventListener("click", doAuditUndo);
  root.querySelectorAll("[data-audit-undo]").forEach(btn => { btn.onclick = doAuditUndo; });

  const readBrowserFileAsAttachment = (file) => new Promise((resolve) => {
    const isImg = String(file.type || "").startsWith("image/");
    const isText = /\.(txt|csv|tsv|json|md|xml|html|js|log)$/i.test(file.name) || String(file.type || "").startsWith("text/");
    const base = { id: "ATT-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 4), name: file.name, path: file.path || "", size: file.size || 0, mime: file.type || "", textPreview: "", dataUrl: "" };
    if (isImg && file.size <= 3 * 1024 * 1024) {
      const r = new FileReader();
      r.onload = () => { base.dataUrl = String(r.result || ""); resolve(base); };
      r.onerror = () => resolve(base);
      r.readAsDataURL(file);
    } else if (isText && file.size <= 250 * 1024) {
      const r = new FileReader();
      r.onload = () => { base.textPreview = String(r.result || "").slice(0, 120000); resolve(base); };
      r.onerror = () => resolve(base);
      r.readAsText(file);
    } else {
      resolve(base);
    }
  });

  const addLocalPickedFiles = async () => {
    if (window.electronAPI?.pickFiles) {
      try {
        const res = await window.electronAPI.pickFiles({ multiple: true });
        const list = Array.isArray(res?.files) ? res.files : (Array.isArray(res) ? res : []);
        if (list.length) {
          list.forEach(f => pendingAttachments.push({
            id: "ATT-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 4),
            name: f.name,
            path: f.path || "",
            size: f.size || 0,
            mime: f.mime || "",
            textPreview: f.textPreview || "",
            dataUrl: f.dataUrl || ""
          }));
          renderAiChat(root, ui, appInfo);
        }
        return;
      } catch (_) {}
    }
    const inp = document.createElement("input");
    inp.type = "file";
    inp.multiple = true;
    inp.onchange = async () => {
      const files = Array.from(inp.files || []);
      for (const f of files) pendingAttachments.push(await readBrowserFileAsAttachment(f));
      if (files.length) renderAiChat(root, ui, appInfo);
    };
    inp.click();
  };

  root.querySelector("#btnAttachFiles")?.addEventListener("click", addLocalPickedFiles);
  root.querySelectorAll("[data-rm-pending-att]").forEach(btn => {
    btn.onclick = () => {
      pendingAttachments.splice(Number(btn.dataset.rmPendingAtt), 1);
      renderAiChat(root, ui, appInfo);
    };
  });

  // Drag & Drop files directly onto chat panel
  const mainPanel = root.querySelector("#aiMainPanel");
  if (mainPanel) {
    mainPanel.ondragover = (e) => {
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
        mainPanel.classList.add("chat-drop-active");
      }
    };
    mainPanel.ondragleave = (e) => {
      if (!mainPanel.contains(e.relatedTarget)) mainPanel.classList.remove("chat-drop-active");
    };
    mainPanel.ondrop = async (e) => {
      mainPanel.classList.remove("chat-drop-active");
      const files = Array.from(e.dataTransfer?.files || []);
      if (!files.length) return;
      e.preventDefault();
      for (const f of files) pendingAttachments.push(await readBrowserFileAsAttachment(f));
      ui.toast(`${files.length} arquivo(s) anexado(s)!`);
      renderAiChat(root, ui, appInfo);
    };
  }

  // Attachment card buttons (Download, Save to Files tab, Ask Agent)
  const resolveAttachmentByKey = (key) => {
    const [mid, idxStr] = String(key || "").split(":");
    const msg = allRoomMsgs.find(m => m.id === mid);
    const att = msg?.attachments?.[Number(idxStr)];
    return { msg, att };
  };
  root.querySelectorAll("[data-att-dl]").forEach(btn => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const { att } = resolveAttachmentByKey(btn.dataset.attDl);
      if (!att) return;
      if (window.electronAPI?.saveAttachment) {
        try {
          const dataBase64 = att.dataUrl?.includes(",") ? att.dataUrl.split(",")[1] : "";
          const r = await window.electronAPI.saveAttachment({ name: att.name, dataBase64, textContent: att.textPreview || "" });
          if (r?.ok) {
            if (r.filePath) downloadedFilePaths.push({ name: att.name, path: r.filePath, savedAt: Date.now() });
            ui.toast(`Arquivo salvo: ${r.filePath || att.name}`);
            return;
          }
        } catch (_) {}
      }
      const href = att.dataUrl || URL.createObjectURL(new Blob([att.textPreview || ""], { type: att.mime || "text/plain" }));
      const a = document.createElement("a");
      a.href = href;
      a.download = att.name || "anexo";
      a.click();
      ui.toast(`Baixando ${att.name}...`);
    };
  });
  root.querySelectorAll("[data-att-savefile]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const { att } = resolveAttachmentByKey(btn.dataset.attSavefile);
      if (!att) return;
      proj.files = proj.files || [];
      proj.files.unshift({
        id: "FL" + Date.now().toString(36),
        name: att.name,
        type: String(att.mime || "").startsWith("image/") ? "Imagem" : "Documento",
        url: att.dataUrl || "",
        localPath: att.path || "",
        source: "Chat",
        desc: att.textPreview ? att.textPreview.slice(0, 300) : `Anexo salvo do chat (${roomMeta.name})`,
        tags: ["Chat"]
      });
      store.save(true);
      ui.toast(`"${att.name}" salvo na aba Arquivos & Links!`);
    };
  });
  root.querySelectorAll("[data-att-askbot]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const { att } = resolveAttachmentByKey(btn.dataset.attAskbot);
      if (!att) return;
      const inp = root.querySelector("#aiPrompt");
      if (inp) {
        inp.value = `@${myBot.name} analise o arquivo anexado "${att.name}"${att.path ? ` (caminho: ${att.path})` : ""} e resuma os dados principais.`;
        inp.focus();
      }
    };
  });

  // Slash prompt popover
  const showSlashPromptPopup = (anchorEl, filterText = "") => {
    document.getElementById("slashPromptPop")?.remove();
    const q = String(filterText || "").toLowerCase();
    const matches = SLASH_PROMPTS.filter(p => !q || p.cmd.includes(q) || p.label.toLowerCase().includes(q));
    if (!matches.length) return;
    const rect = anchorEl.getBoundingClientRect();
    const pop = document.createElement("div");
    pop.id = "slashPromptPop";
    pop.className = "glass-strong";
    pop.style.cssText = `position:fixed;left:${Math.max(10, rect.left)}px;bottom:${Math.max(12, window.innerHeight - rect.top + 8)}px;z-index:3600;width:300px;max-width:90vw;padding:6px;border-radius:12px;border:1px solid var(--border-strong);display:flex;flex-direction:column;gap:4px;box-shadow:0 16px 40px rgba(0,0,0,0.55);`;
    pop.innerHTML = matches.map(p => `
      <button type="button" class="mention-item" data-sp-cmd="${esc(p.cmd)}" style="flex-direction:column;align-items:flex-start;gap:2px;">
        <strong class="mono" style="color:var(--neon-cyan);font-size:12px;">${esc(p.cmd)}</strong>
        <span style="font-size:11px;color:var(--muted);">${esc(p.label)}</span>
      </button>
    `).join("");
    document.body.appendChild(pop);

    const closePop = (ev) => {
      if (!pop.contains(ev.target) && ev.target !== anchorEl) {
        pop.remove();
        document.removeEventListener("click", closePop);
      }
    };
    setTimeout(() => document.addEventListener("click", closePop), 0);

    pop.querySelectorAll("[data-sp-cmd]").forEach(b => {
      b.onclick = () => {
        const chosen = SLASH_PROMPTS.find(x => x.cmd === b.dataset.spCmd);
        const inp = root.querySelector("#aiPrompt");
        if (chosen && inp) {
          inp.value = chosen.prompt;
          inp.focus();
        }
        pop.remove();
        document.removeEventListener("click", closePop);
      };
    });
  };

  const slashBtn = root.querySelector("#btnSlashPrompts");
  if (slashBtn) {
    slashBtn.onclick = (e) => {
      e.stopPropagation();
      if (document.getElementById("slashPromptPop")) document.getElementById("slashPromptPop").remove();
      else showSlashPromptPopup(slashBtn, "");
    };
  }
  const promptEl = root.querySelector("#aiPrompt");
  if (promptEl) {
    promptEl.addEventListener("input", () => {
      const val = promptEl.value;
      if (val.startsWith("/") && !val.includes(" ") && val.length <= 24) {
        showSlashPromptPopup(promptEl, val);
      } else {
        document.getElementById("slashPromptPop")?.remove();
      }
      // Throttled live typing broadcast
      const now = Date.now();
      if (val.trim() && now - lastTypingSentAt > 1500) {
        lastTypingSentAt = now;
        collab.send?.({ type: "typing", roomId: activeRoomId, user: store.session.name, active: true });
      }
      clearTimeout(typingStopTimer);
      typingStopTimer = setTimeout(() => {
        collab.send?.({ type: "typing", roomId: activeRoomId, user: store.session.name, active: false });
      }, 2800);
    });

    // Ctrl+V paste image directly into composer attachments
    promptEl.addEventListener("paste", (e) => {
      const items = Array.from(e.clipboardData?.items || []);
      const imgItem = items.find(it => it.kind === "file" && String(it.type || "").startsWith("image/"));
      if (!imgItem) return;
      const file = imgItem.getAsFile();
      if (!file) return;
      e.preventDefault();
      if (file.size > 3 * 1024 * 1024) {
        ui.toast("Imagem colada excede o limite de 3 MB.");
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const ext = (file.type.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "") || "png";
        const fname = `imagem-colada-${Date.now()}.${ext}`;
        pendingAttachments.push({
          id: "ATT-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 4),
          name: fname,
          path: "",
          size: file.size || 0,
          mime: file.type || "image/png",
          textPreview: "",
          dataUrl: String(reader.result || "")
        });
        ui.toast(`Imagem colada anexada (${fname})!`);
        renderAiChat(root, ui, appInfo);
      };
      reader.readAsDataURL(file);
    });
  }

  // ==================== COMPOSER FULL EMOJI PICKER ====================
  const emojiBtn = root.querySelector("#btnComposerEmoji");
  if (emojiBtn) {
    emojiBtn.onclick = (e) => {
      e.stopPropagation();
      openFullEmojiPicker(emojiBtn, (em) => {
        const inp = root.querySelector("#aiPrompt");
        if (inp) {
          const st = inp.selectionStart ?? inp.value.length;
          const en = inp.selectionEnd ?? inp.value.length;
          inp.value = inp.value.slice(0, st) + em + inp.value.slice(en);
          inp.focus();
          try { inp.setSelectionRange(st + em.length, st + em.length); } catch (_) {}
        }
      });
    };
  }

  // ==================== SEND MESSAGE ====================
  const sendMsg = () => {
    const inp = root.querySelector("#aiPrompt");
    const text = inp.value.trim();
    if (!text && !pendingAttachments.length) return;
    document.getElementById("slashPromptPop")?.remove();

    const editingId = inp.getAttribute("data-editing");
    inp.value = "";

    if (editingId) {
      const idx = allRoomMsgs.findIndex(m => m.id === editingId);
      if (idx >= 0) {
        allRoomMsgs[idx].content = text;
        allRoomMsgs[idx].ts = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
        ui.toast("Mensagem editada.");
      }
      inp.removeAttribute("data-editing");
      store.save(true, true);
      renderAiChat(root, ui, appInfo);
      return;
    }

    const msgAttachments = pendingAttachments.length ? pendingAttachments.splice(0, pendingAttachments.length) : [];
    const humanMsg = {
      id: "AIM-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      senderType: "human",
      authorId: store.session.sessionId,
      authorName: store.session.name,
      color: store.session.color,
      content: text || (msgAttachments.length ? `📎 Enviou ${msgAttachments.length} anexo(s)` : ""),
      attachments: msgAttachments,
      replyTo: replyDraft ? { ...replyDraft } : null,
      ts: new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    };
    replyDraft = null;

    if (isBotDirect && activeBot) {
      appendRoomMsg(proj, activeBot.id, humanMsg, false);
      if (activeBot.isMine) {
        runMyBotReply({
          roomId: activeBot.id,
          channelType: "direct",
          requesterPeerId: store.session.sessionId,
          requesterName: store.session.name,
          promptText: text
        });
      } else {
        collab.send?.({ type: "ai-direct-req", targetBotId: activeBot.id, message: humanMsg });
      }
      return;
    }

    // General, Custom Group, or Human DM
    appendRoomMsg(proj, activeRoomId, humanMsg, true, {
      targetBotId: generalTargetBotId,
      groupMeta: grpObj ? { id: grpObj.id, name: grpObj.name, type: grpObj.type, members: grpObj.members || [] } : undefined
    });

    if (isDm) return; // Human 1:1 DM does not auto-invoke AI bots

    // Default MENTION-ONLY rule unless explicitly targeted or configured as "always"
    const rule = getEffectiveBotRoomRule(grpObj, activeRoomId, myBot, activeProf);
    if (!rule.enabled || rule.mode === "muted") return;

    const mentionedMine = isBotExplicitlyMentioned(text, myBot);
    const shouldMyBotRun =
      generalTargetBotId === myBot.id ||
      generalTargetBotId === "all" ||
      mentionedMine ||
      (generalTargetBotId === "auto" && rule.mode === "always");

    if (shouldMyBotRun) {
      runMyBotReply({
        roomId: activeRoomId,
        channelType: isGeneral ? "general" : "group",
        requesterPeerId: store.session.sessionId,
        requesterName: store.session.name,
        promptText: text,
        replyToMsg: humanMsg
      });
    }
  };

  root.querySelector("#aiSend").onclick = sendMsg;
  root.querySelector("#aiPrompt").onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMsg(); }
  };
}
