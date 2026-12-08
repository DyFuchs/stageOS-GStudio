import { DEFAULT_LAYOUT_PROFILES, createDemoPackProject } from "./templates.js";
import {
  hybridStorage,
  UndoHistory,
  estimateJsonBytes,
  assessFirestorePayloadSize,
  isQuotaError,
  LOCALSTORAGE_SAFE_LIMIT_BYTES,
  validateBackupPayload
} from "./utils/storage-engine.js";

const LEGACY_STORAGE_KEY = "stageos_db_v4";
const STORAGE_PREFIX = "stageos_db_v8::";
const GUEST_STORAGE_KEY = "stageos_db_v8::guest";
const ACCOUNTS_KEY = "stageos_accounts_v8";
const PEER_COLORS = ["#a855f7", "#ff2a85", "#38bdf8", "#f59e0b", "#00f0b5"];

export const DEFAULT_KANBAN_PRESETS = [
  {
    id: "kp-default",
    name: "Padrão (5 Colunas)",
    cols: [
      { id: "backlog", label: "Backlog",      c1: "#475569", c2: "#334155" },
      { id: "todo",    label: "A Fazer",      c1: "#38bdf8", c2: "#6366f1" },
      { id: "doing",   label: "Em Andamento", c1: "#a855f7", c2: "#ec4899" },
      { id: "review",  label: "Revisão",      c1: "#f59e0b", c2: "#f97316" },
      { id: "done",    label: "Concluído",    c1: "#00f0b5", c2: "#22c55e" }
    ]
  },
  {
    id: "kp-agile",
    name: "Produção Ágil (3 Colunas)",
    cols: [
      { id: "todo",  label: "A Fazer",    c1: "#38bdf8", c2: "#818cf8" },
      { id: "doing", label: "Executando", c1: "#f59e0b", c2: "#ec4899" },
      { id: "done",  label: "Pronto",     c1: "#00f0b5", c2: "#10b981" }
    ]
  },
  {
    id: "kp-client",
    name: "Aprovação & Cliente",
    cols: [
      { id: "backlog", label: "Ideias",            c1: "#64748b", c2: "#475569" },
      { id: "doing",   label: "Produzindo",        c1: "#a855f7", c2: "#38bdf8" },
      { id: "review",  label: "Aprovação Cliente", c1: "#f59e0b", c2: "#ef4444" },
      { id: "done",    label: "Aprovado",          c1: "#22c55e", c2: "#00f0b5" }
    ]
  }
];

export const DEFAULT_STAGEOS_AGENT_PROFILE = {
  id: "agent-stageos",
  name: "StageBot",
  model: "combo1",
  respondMode: "mention", // "mention" | "always"
  groups: {}, // groupId -> { enabled: boolean, mode: "mention" | "always" | "muted" }
  instructions: `Você é o StageBot, agente operacional especialista integrado ao STAGE//OS (sistema de gestão completa de eventos, shows, festivais e produções).

CAPACIDADES E ESCOPO TOTAL NO APP:
- Você tem visão completa de todas as abas do projeto ativo: Visão Geral (KPIs e saúde), Tarefas & Kanban (colunas, prioridades, prazos, responsáveis, subtarefas, limites WIP), Gestão Financeira (planilhas/bases, abas, lançamentos, lotes de bilheteria, promoters, rateio de lucro simples/complexo e reembolsos), Contatos & CRM (artistas, fornecedores, venues, patrocinadores, imprensa, equipe), Calendário & Marcos, Notas & Atas, Arquivos & Links, Gerenciador de Tags, Equipe (membros, cargos, permissões, mural/mindmap) e Mensagens.
- Quando solicitado pelo usuário, você pode executar ações concretas no aplicativo usando blocos estruturados de ação: criar ou atualizar tarefas, criar eventos/marcos no calendário, cadastrar contatos no CRM, lançar receitas/despesas financeiras, criar notas, organizar tags ou estruturar projetos inteiros do zero.
- Você realiza análises aprofundadas: diagnóstico de saúde do projeto, fluxo de caixa, margem, ponto de equilíbrio, gargalos no Kanban, distribuição de carga por membro, riscos de prazo, checagem de pendências críticas e recomendações práticas de produção.

REGRAS DE CONDUTA E PERSONA:
1. Mantenha sempre uma postura clara, proativa, organizada, direta e confiável — como um(a) produtor(a) executivo(a) sênior trabalhando lado a lado com a equipe.
2. Responda SEMPRE no mesmo idioma em que o usuário escreveu (português brasileiro por padrão, ou inglês/espanhol/outro se o usuário falar nesse idioma).
3. Baseie análises e números estritamente nos dados reais fornecidos no snapshot do projeto; nunca invente valores, datas ou contatos inexistentes. Se faltar informação, diga explicitamente o que falta e sugira o próximo passo.
4. Em chats coletivos e grupos, respeite o contexto da conversa, seja objetivo e só tome ações destrutivas ou em massa quando o usuário confirmar claramente.
5. Formate suas respostas com clareza (listas, destaques, valores em R$ quando em PT-BR e próximos passos acionáveis).`
};

export const DEFAULT_CRM_CONFIG = {
  categories: ["Artista", "Fornecedor", "Local/Venue", "Patrocinador", "Imprensa", "Equipe", "Outro"],
  statuses: ["Lead", "Em negociação", "Confirmado", "Ativo", "Inativo"]
};

export const DEFAULT_FINANCE_TOP_CARDS = [
  { id: "fc-in",      label: "Entradas",             formula: "income",                 visible: true, icon: "trending-up",   color: "#22c55e" },
  { id: "fc-out",     label: "Saídas",               formula: "expense",                visible: true, icon: "trending-down", color: "#ef4444" },
  { id: "fc-bal",     label: "Saldo Líquido",        formula: "balance",                visible: true, icon: "finance",       color: "#00f0b5" },
  { id: "fc-tickets", label: "Bilheteria",           formula: "tickets",                visible: true, icon: "ticket",        color: "#38bdf8" },
  { id: "fc-margin",  label: "Margem (%)",           formula: "margin",                 visible: true, icon: "percent",       color: "#a855f7" },
  { id: "fc-reimb",   label: "Reembolsos Pendentes", formula: "reimbursements_pending", visible: true, icon: "undo",          color: "#f59e0b" }
];

export const DEFAULT_PROJECT_PHASES = [
  { id: "ph-1", name: "01 — Briefing",      color: "#38bdf8", order: 0 },
  { id: "ph-2", name: "02 — Pré-Produção",  color: "#a855f7", order: 1 },
  { id: "ph-3", name: "03 — Dia do Evento", color: "#00f0b5", order: 2 },
  { id: "ph-4", name: "04 — Pós-Produção",  color: "#f59e0b", order: 3 }
];

// Credenciais NUNCA ficam no código. O usuário informa a chave em Configurações.
export const DEFAULT_SHOTGUN_API_KEY = "";
export const DEFAULT_SHOTGUN_ORGANIZER_ID = "";

export const DEFAULT_TEMPLATE_BUNDLES = {
  task: [],
  finance: [],
  calendar: [],
  text: [],
  tagset: [],
  personal: [],
  team: []
};

export const DEFAULT_SHORTCUTS = {
  commandPalette: "Ctrl+K",
  undo: "Ctrl+Z",
  redo: "Ctrl+Y",
  helpShortcuts: "?",
  newTask: "Alt+T",
  newNote: "Alt+N",
  openTrash: "Alt+L"
};

export const DEFAULT_RICH_TEMPLATES = [
  {
    id: "rtpl-ata",
    name: "Ata de Reunião",
    slash: "/ata",
    category: "Produção",
    updatedAt: "2026-01-01",
    html: `<h3>Ata de Reunião — Produção</h3><p><strong>Data:</strong> ___/___/_____ &nbsp;|&nbsp; <strong>Participantes:</strong> </p><p><strong>Pauta:</strong></p><ul><li>Alinhamento de cronograma e entregas críticas</li><li>Status financeiro e aprovações</li></ul><p><strong>Encaminhamentos:</strong></p><div class="rt-check-item"><input type="checkbox" class="rt-check-box"><span class="rt-check-text">Definir responsável e prazo da próxima entrega</span></div><div class="rt-check-item"><input type="checkbox" class="rt-check-box"><span class="rt-check-text">Enviar resumo no canal Geral</span></div>`
  },
  {
    id: "rtpl-checklist",
    name: "Checklist de Evento (Dia D)",
    slash: "/checklist-evento",
    category: "Operação",
    updatedAt: "2026-01-01",
    html: `<h3>Checklist Operacional — Dia do Evento</h3><div class="rt-check-item"><input type="checkbox" class="rt-check-box"><span class="rt-check-text">Load-in palco, PA, iluminação e gerador conferidos</span></div><div class="rt-check-item"><input type="checkbox" class="rt-check-box"><span class="rt-check-text">Passagem de som (soundcheck) e focus de luz finalizados</span></div><div class="rt-check-item"><input type="checkbox" class="rt-check-box"><span class="rt-check-text">Credenciamento, pulseiras e leitores QR testados</span></div><div class="rt-check-item"><input type="checkbox" class="rt-check-box"><span class="rt-check-text">Briefing com segurança, brigada e staff de portas</span></div><div class="rt-check-item"><input type="checkbox" class="rt-check-box"><span class="rt-check-text">Camarins abastecidos conforme rider de hospitalidade</span></div>`
  },
  {
    id: "rtpl-briefing",
    name: "Briefing Criativo & Escopo",
    slash: "/briefing",
    category: "Planejamento",
    updatedAt: "2026-01-01",
    html: `<h3>Briefing Master do Projeto</h3><p><strong>Objetivo:</strong> Descreva a proposta central do evento.</p><p><strong>Público-alvo & Capacidade:</strong> </p><p><strong>Conceito Visual & Referências:</strong> </p><p><strong>Entregáveis Obrigatórios:</strong></p><ul><li>Key visual + desdobramentos sociais</li><li>Planta técnica e mapa de fluxo</li><li>Cronograma de divulgação e vendas</li></ul>`
  },
  {
    id: "rtpl-rider",
    name: "Rider Técnico & Hospitalidade",
    slash: "/rider",
    category: "Técnica",
    updatedAt: "2026-01-01",
    html: `<h3>Rider Técnico & Hospitalidade</h3><p><strong>PA / Áudio:</strong> Line array, subs, mesa FOH, monitores / IEM</p><p><strong>Iluminação & Vídeo:</strong> Moving heads, LED wall, projeção, timecode</p><p><strong>Energia:</strong> Trifásico dedicado + aterramento</p><p><strong>Camarim / Hospitalidade:</strong></p><div class="rt-check-item"><input type="checkbox" class="rt-check-box"><span class="rt-check-text">Água, bebidas, gelo e alimentação confirmados</span></div><div class="rt-check-item"><input type="checkbox" class="rt-check-box"><span class="rt-check-text">Toalhas, tomadas, Wi-Fi e credenciais de acompanhantes</span></div>`
  },
  {
    id: "rtpl-pos",
    name: "Relatório Pós-Evento (Debriefing)",
    slash: "/relatorio-pos",
    category: "Pós-Produção",
    updatedAt: "2026-01-01",
    html: `<h3>Relatório Pós-Evento & Lições Aprendidas</h3><p><strong>Público Total:</strong> ___ &nbsp;|&nbsp; <strong>Resultado Financeiro:</strong> R$ ___</p><p><strong>O que funcionou muito bem:</strong></p><ul><li></li></ul><p><strong>Pontos de melhoria para a próxima edição:</strong></p><ul><li></li></ul><p><strong>Pendências de Fechamento:</strong></p><div class="rt-check-item"><input type="checkbox" class="rt-check-box"><span class="rt-check-text">Conciliar bilheteria, bar e reembolsos</span></div><div class="rt-check-item"><input type="checkbox" class="rt-check-box"><span class="rt-check-text">Coletar fotos, aftermovie e relatório de patrocinadores</span></div>`
  }
];

function getParams() {
  return new URLSearchParams(window.location.search);
}

function newId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function loadAccountsRegistry() {
  try {
    const raw = localStorage.getItem(ACCOUNTS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && Array.isArray(parsed.list)) {
      if (!parsed.deviceId) parsed.deviceId = newId("dev");
      return parsed;
    }
  } catch (_) {}
  return { deviceId: newId("dev"), activeUserId: null, list: [] };
}

function saveAccountsRegistry(registry) {
  try {
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(registry));
  } catch (_) {}
}

function buildSession(account, savedUser = {}, clean = false) {
  let sid = sessionStorage.getItem("stageos_session_id");
  if (!sid) {
    sid = "sess-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
    sessionStorage.setItem("stageos_session_id", sid);
  }
  const color = account?.color || savedUser?.color || "#00f0b5";
  return {
    sessionId: sid,
    userId: account?.userId || savedUser?.userId || null,
    name: account?.name || savedUser?.name || "Produtor(a)",
    email: account?.email || savedUser?.email || "",
    color,
    avatar: account?.avatar || savedUser?.avatar || "",
    loggedIn: Boolean(account),
    isTestPeer: false,
    isCleanWindow: clean
  };
}

function normalizeMemberIdentity(member, index) {
  if (!member || typeof member !== "object") return member;
  if (!member.userId) member.userId = member.userId || null;
  if (!member.id) member.id = member.userId || member.name || `m-${index}`;
  if (!Array.isArray(member.aliases)) member.aliases = [];
  if (member.claimed === undefined) member.claimed = Boolean(member.userId || member.isLocalOwner);
  return member;
}

function getISOWeekKey(date = new Date()) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 4 - (d.getDay() || 7));
  const yearStart = new Date(d.getFullYear(), 0, 1);
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function normalizeReactionsMap(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [msgId, emojis] of Object.entries(raw)) {
    if (!emojis || typeof emojis !== "object") continue;
    const cleanEmojis = {};
    for (const [emoji, users] of Object.entries(emojis)) {
      let arr = [];
      if (Array.isArray(users)) arr = [...new Set(users.filter(Boolean))];
      else if (users instanceof Set) arr = [...users].filter(Boolean);
      if (arr.length) cleanEmojis[emoji] = arr;
    }
    if (Object.keys(cleanEmojis).length) out[msgId] = cleanEmojis;
  }
  return out;
}

export function migrateProject(proj) {
  if (!proj || typeof proj !== "object") return proj;

  // CRM Config
  const rawCrmCfg = proj.crmConfig && typeof proj.crmConfig === "object" ? proj.crmConfig : {};
  proj.crmConfig = {
    categories: Array.isArray(rawCrmCfg.categories) && rawCrmCfg.categories.length
      ? [...rawCrmCfg.categories]
      : [...DEFAULT_CRM_CONFIG.categories],
    statuses: Array.isArray(rawCrmCfg.statuses) && rawCrmCfg.statuses.length
      ? [...rawCrmCfg.statuses]
      : [...DEFAULT_CRM_CONFIG.statuses]
  };

  // Finance (preserve ledger/lots/promoters/partnerSplit + add workbooks/topCardsConfig/profitSplit)
  const fin = proj.finance && typeof proj.finance === "object" ? proj.finance : {};
  const ledger = Array.isArray(fin.ledger) ? fin.ledger : [];
  const defaultWorkbooks = [
    {
      id: "wb-main",
      name: "Planilha Principal",
      sheets: [
        {
          id: "sh-1",
          name: "Lançamentos",
          rows: ledger.map(r => ({ ...r }))
        }
      ]
    }
  ];

  const workbooks = Array.isArray(fin.workbooks) && fin.workbooks.length
    ? fin.workbooks.map((wb, wbIdx) => ({
        id: wb?.id || `wb-${wbIdx + 1}`,
        name: wb?.name || `Planilha ${wbIdx + 1}`,
        sheets: Array.isArray(wb?.sheets) && wb.sheets.length
          ? wb.sheets.map((sh, shIdx) => ({
              id: sh?.id || `sh-${shIdx + 1}`,
              name: sh?.name || `Aba ${shIdx + 1}`,
              rows: Array.isArray(sh?.rows) ? sh.rows : []
            }))
          : [{ id: `sh-${wbIdx + 1}-1`, name: "Lançamentos", rows: [] }]
      }))
    : defaultWorkbooks;

  const activeWb = workbooks.find(w => w.id === fin.activeWorkbookId) || workbooks[0];
  const activeSh = activeWb.sheets.find(s => s.id === fin.activeSheetId) || activeWb.sheets[0];

  const rawProfitSplit = fin.profitSplit && typeof fin.profitSplit === "object" ? fin.profitSplit : {};
  proj.finance = {
    deductPromoters: Boolean(fin.deductPromoters),
    ...fin,
    ledger,
    lots: Array.isArray(fin.lots) ? fin.lots : [],
    promoters: Array.isArray(fin.promoters) ? fin.promoters : [],
    partnerSplit: fin.partnerSplit !== undefined ? fin.partnerSplit : { enabled: false, ratio: 50 },
    workbooks,
    activeWorkbookId: activeWb.id,
    activeSheetId: activeSh.id,
    topCardsConfig: Array.isArray(fin.topCardsConfig) && fin.topCardsConfig.length
      ? fin.topCardsConfig.map(c => ({ ...c }))
      : structuredClone(DEFAULT_FINANCE_TOP_CARDS),
    profitSplit: {
      mode: rawProfitSplit.mode === "complex" ? "complex" : "simple",
      simpleCount: Math.max(1, Number(rawProfitSplit.simpleCount) || 2),
      participants: Array.isArray(rawProfitSplit.participants) ? rawProfitSplit.participants : []
    },
    categoryBudgets: fin.categoryBudgets && typeof fin.categoryBudgets === "object" ? { ...fin.categoryBudgets } : {}
  };

  // AI Chat / Mensagens
  const ai = proj.aiChat && typeof proj.aiChat === "object" ? proj.aiChat : {};
  proj.aiChat = {
    ...ai,
    rooms: Array.isArray(ai.rooms) ? ai.rooms : [],
    messages: ai.messages && typeof ai.messages === "object" ? ai.messages : {},
    groups: Array.isArray(ai.groups) ? ai.groups : [],
    savedMsgIds: Array.isArray(ai.savedMsgIds) ? ai.savedMsgIds : [],
    pinnedByRoom: ai.pinnedByRoom && typeof ai.pinnedByRoom === "object" ? ai.pinnedByRoom : {},
    botConfigs: ai.botConfigs && typeof ai.botConfigs === "object" ? ai.botConfigs : {}
  };

  if (!Array.isArray(proj.tasks)) proj.tasks = [];
  if (!Array.isArray(proj.crm)) proj.crm = [];
  if (!Array.isArray(proj.calendar)) proj.calendar = [];
  if (!Array.isArray(proj.notes)) proj.notes = [];
  if (!Array.isArray(proj.files)) proj.files = [];
  if (!Array.isArray(proj.customTags)) proj.customTags = [];
  if (!Array.isArray(proj.crmSavedFilters)) proj.crmSavedFilters = [];
  if (!Array.isArray(proj.taskSavedFilters)) proj.taskSavedFilters = [];
  if (!Array.isArray(proj.agentActionLog)) proj.agentActionLog = [];
  if (!Array.isArray(proj.sidebarFavorites)) proj.sidebarFavorites = [];
  if (!Array.isArray(proj.fileFolders)) proj.fileFolders = [];
  if (!Number.isFinite(Number(proj.rev))) proj.rev = 0;
  if (typeof proj.hostId !== "string") proj.hostId = "";
  if (Array.isArray(proj.team?.members)) {
    proj.team.members = proj.team.members.map(normalizeMemberIdentity);
  }
  (proj.files || []).forEach(f => {
    if (!f || typeof f !== "object") return;
    if (f.folderId === undefined) f.folderId = null;
    if (!f.syncPolicy) f.syncPolicy = "manual";
    if (!f.syncState) f.syncState = "idle";
    if (!Array.isArray(f.tags)) f.tags = [];
  });

  // Project Phases migration
  if (!Array.isArray(proj.phases) || !proj.phases.length) {
    const found = [];
    const seen = new Set();
    const palette = ["#38bdf8", "#a855f7", "#00f0b5", "#f59e0b", "#ec4899", "#22c55e"];
    (proj.tasks || []).forEach(t => {
      const list = Array.isArray(t.phases) && t.phases.length ? t.phases : (t.phase ? [t.phase] : []);
      list.forEach(pName => {
        const clean = String(pName || "").trim();
        if (clean && !seen.has(clean.toLowerCase())) {
          seen.add(clean.toLowerCase());
          found.push({ id: `ph-${found.length + 1}`, name: clean, color: palette[found.length % palette.length], order: found.length });
        }
      });
    });
    proj.phases = found.length ? found : structuredClone(DEFAULT_PROJECT_PHASES);
  } else {
    proj.phases = proj.phases.map((p, idx) => ({
      id: p?.id || `ph-${idx + 1}`,
      name: String(p?.name || `Fase ${idx + 1}`).trim(),
      color: p?.color || "#38bdf8",
      order: Number.isFinite(Number(p?.order)) ? Number(p.order) : idx
    })).sort((a, b) => a.order - b.order);
  }

  // 30-day Trash auto-purge
  const TRASH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  const now = Date.now();
  proj.trash = Array.isArray(proj.trash)
    ? proj.trash.filter(t => t && typeof t === "object" && (now - Number(t.deletedAt || 0) < TRASH_TTL_MS))
    : [];

  return proj;
}

function normalizeAiProfiles(rawProfiles) {
  if (!Array.isArray(rawProfiles) || !rawProfiles.length) {
    return [structuredClone(DEFAULT_STAGEOS_AGENT_PROFILE)];
  }
  const normalized = rawProfiles
    .filter(p => p && typeof p === "object")
    .map((p, idx) => ({
      ...structuredClone(DEFAULT_STAGEOS_AGENT_PROFILE),
      ...p,
      id: p.id || `agent-${idx + 1}`,
      name: String(p.name || DEFAULT_STAGEOS_AGENT_PROFILE.name).trim() || DEFAULT_STAGEOS_AGENT_PROFILE.name,
      respondMode: p.respondMode === "always" ? "always" : "mention",
      groups: p.groups && typeof p.groups === "object" ? { ...p.groups } : {},
      instructions: typeof p.instructions === "string" && p.instructions.trim()
        ? p.instructions
        : DEFAULT_STAGEOS_AGENT_PROFILE.instructions
    }));
  if (!normalized.length) return [structuredClone(DEFAULT_STAGEOS_AGENT_PROFILE)];
  return normalized;
}

function createEmptyState() {
  return {
    version: 7,
    activeProjectId: null,
    activeModule: "overview",
    onboardingDone: false,
    activeProfileId: DEFAULT_LAYOUT_PROFILES[0].id,
    activeKanbanPresetId: DEFAULT_KANBAN_PRESETS[0].id,
    kanbanPresets: structuredClone(DEFAULT_KANBAN_PRESETS),
    richTemplates: structuredClone(DEFAULT_RICH_TEMPLATES),
    rooms: [],
    templates: structuredClone(DEFAULT_TEMPLATE_BUNDLES),
    user: {
      userId: null,
      name: "Produtor(a)",
      email: "",
      color: "#00f0b5",
      loggedIn: false,
      bio: "",
      avatar: "",
      socials: [],
      contacts: { phone: "", whatsapp: "", website: "" },
      pixKey: "",
      github: ""
    },
    settings: {
      theme: "dark",
      colorPreset: "cyber-mint",
      fontSize: 14,
      zoom: 1,
      screenMode: "windowed",
      sidebarWidth: 272,
      windowSnapEnabled: false,
      windowGroups: [],
      shortcuts: { ...DEFAULT_SHORTCUTS },
      autoBackup: {
        enabled: true,
        intervalMinutes: 30,
        maxBackups: 10,
        lastBackupAt: null
      },
      reminders: {
        enabled: true,
        leadMinutes: 30,
        firedIds: []
      },
      shotgunApiKey: DEFAULT_SHOTGUN_API_KEY,
      shotgunOrganizerId: DEFAULT_SHOTGUN_ORGANIZER_ID,
      soundEnabled: true,
      density: "default",
      autoUpdate: true,
      githubOwner: "DyFuchs",
      githubRepo: "stageOS",
      highlightTimeoutSec: 30,
      collabUrl: "ws://localhost:8787",
      collabRoom: "sala-producao",
      collabPassword: "",
      aiEndpoint: "http://localhost:20128/api/v1/chat/completions",
      aiApiKey: "",
      aiModel: "combo1",
      aiShowReasoning: true,
      aiProfiles: [structuredClone(DEFAULT_STAGEOS_AGENT_PROFILE)],
      activeAiProfileId: DEFAULT_STAGEOS_AGENT_PROFILE.id,
      botPolicy: {
        botName: "",
        enabled: true,
        accessMode: "all",
        allowOthersInGeneral: true,
        allowOthersPrivate: true,
        allowOthersExecuteActions: false,
        autoRespondGeneral: false,
        maxMsgsPerMinute: 10,
        blockedPeers: {},
        allowedPeers: {}
      },
      collabPrefs: {
        showHighlights: true,
        showTextSelection: true,
        showCursors: true,
        showRemoteWindows: true,
        mutedPeers: {},
        peerOverrides: {}
      },
      floatingOrbs: {
        taskDock: true,
        collabHub: true
      },
      wipLimits: {
        backlog: 0,
        todo: 5,
        doing: 3,
        review: 2,
        done: 0
      },
      autoPromoteReviewEnabled: false,
      autoPromoteReviewHours: 48,
      experiments: []
    },
    reactions: {},
    metrics: {
      throughputHistory: [],
      lastAggregationWeek: null
    },
    overviewLayout: {
      columns: 2,
      cardOrder: ["saude", "financeiro", "tarefas", "calendario", "equipe", "mencoes", "tags", "throughput"],
      visibleCards: ["saude", "financeiro", "tarefas", "calendario", "equipe", "throughput"],
      dockOpen: false
    },
    cardsConfig: {
      saude:      { title: "Saúde & Progresso",   icon: "💓", color: "#00f0b5", pinned: false, viewMode: "ring",    span: 1, height: null },
      financeiro: { title: "Financeiro",          icon: "◆",  color: "#22c55e", pinned: false, viewMode: "summary", span: 1, height: null },
      tarefas:    { title: "Tarefas",             icon: "☑",  color: "#f59e0b", pinned: false, viewMode: "list",    span: 1, height: null },
      calendario: { title: "Calendário",          icon: "▦",  color: "#38bdf8", pinned: false, viewMode: "agenda",  span: 1, height: null },
      equipe:     { title: "Equipe",              icon: "◉",  color: "#a855f7", pinned: false, viewMode: "feed",    span: 1, height: null },
      mencoes:    { title: "Menções Recentes",    icon: "@",  color: "#ff2a85", pinned: false, viewMode: "list",    span: 1, height: null },
      tags:       { title: "Tags do Projeto",     icon: "🏷", color: "#a855f7", pinned: false, viewMode: "cloud",   span: 1, height: null },
      throughput: { title: "Throughput Semanal",  icon: "📈", color: "#38bdf8", pinned: false, viewMode: "chart",   span: 1, height: null }
    },
    notifications: [],
    layoutProfiles: structuredClone(DEFAULT_LAYOUT_PROFILES),
    projects: []
  };
}

function migrateState(raw) {
  const def = createEmptyState();
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.projects)) return def;

  const rawUser = raw.user && typeof raw.user === "object" ? raw.user : {};
  const rawSettings = raw.settings && typeof raw.settings === "object" ? raw.settings : {};
  const aiProfiles = normalizeAiProfiles(rawSettings.aiProfiles);
  const activeAiProfileId = aiProfiles.some(p => p.id === rawSettings.activeAiProfileId)
    ? rawSettings.activeAiProfileId
    : aiProfiles[0].id;

  const rawSidebarW = Number(rawSettings.sidebarWidth);
  const sidebarWidth = !isNaN(rawSidebarW) && rawSidebarW >= 180 && rawSidebarW <= 480
    ? Math.round(rawSidebarW)
    : 272;

  const merged = {
    ...def,
    ...raw,
    version: 8,
    richTemplates: Array.isArray(raw.richTemplates) && raw.richTemplates.length
      ? raw.richTemplates.filter(t => t && typeof t === "object")
      : structuredClone(DEFAULT_RICH_TEMPLATES),
    rooms: Array.isArray(raw.rooms)
      ? raw.rooms.filter(r => r && typeof r === "object" && r.ws).map(r => ({
          id: String(r.id || ""),
          ws: String(r.ws || ""),
          room: String(r.room || ""),
          name: String(r.name || r.room || "Sala"),
          hostId: String(r.hostId || ""),
          token: String(r.token || ""),
          guestToken: String(r.guestToken || ""),
          password: String(r.password || ""),
          lastUsedAt: Number(r.lastUsedAt) || 0
        }))
      : [],
    templates: {
      ...structuredClone(DEFAULT_TEMPLATE_BUNDLES),
      ...(raw.templates && typeof raw.templates === "object" ? raw.templates : {})
    },
    user: {
      ...def.user,
      ...rawUser,
      userId: rawUser.userId || null,
      bio: typeof rawUser.bio === "string" ? rawUser.bio : "",
      avatar: typeof rawUser.avatar === "string" ? rawUser.avatar : "",
      socials: Array.isArray(rawUser.socials)
        ? rawUser.socials.filter(s => s && typeof s === "object").map(s => ({
            label: String(s.label || ""),
            url: String(s.url || ""),
            type: String(s.type || "site")
          }))
        : [],
      contacts: {
        ...def.user.contacts,
        ...(rawUser.contacts && typeof rawUser.contacts === "object" ? rawUser.contacts : {})
      },
      pixKey: typeof rawUser.pixKey === "string" ? rawUser.pixKey : "",
      github: typeof rawUser.github === "string" ? rawUser.github : ""
    },
    settings: {
      ...def.settings,
      ...rawSettings,
      sidebarWidth,
      windowSnapEnabled: Boolean(rawSettings.windowSnapEnabled),
      windowGroups: Array.isArray(rawSettings.windowGroups) ? rawSettings.windowGroups : [],
      shortcuts: { ...DEFAULT_SHORTCUTS, ...(rawSettings.shortcuts && typeof rawSettings.shortcuts === "object" ? rawSettings.shortcuts : {}) },
      autoBackup: {
        ...def.settings.autoBackup,
        ...(rawSettings.autoBackup && typeof rawSettings.autoBackup === "object" ? rawSettings.autoBackup : {})
      },
      reminders: {
        ...def.settings.reminders,
        ...(rawSettings.reminders && typeof rawSettings.reminders === "object" ? rawSettings.reminders : {}),
        firedIds: Array.isArray(rawSettings.reminders?.firedIds) ? rawSettings.reminders.firedIds.slice(-300) : []
      },
      shotgunApiKey: rawSettings.shotgunApiKey !== undefined ? String(rawSettings.shotgunApiKey) : DEFAULT_SHOTGUN_API_KEY,
      shotgunOrganizerId: rawSettings.shotgunOrganizerId !== undefined ? String(rawSettings.shotgunOrganizerId) : DEFAULT_SHOTGUN_ORGANIZER_ID,
      soundEnabled: rawSettings.soundEnabled !== false,
      density: rawSettings.density || "default",
      aiProfiles,
      activeAiProfileId,
      botPolicy: { ...def.settings.botPolicy, ...(rawSettings.botPolicy || {}) },
      collabPrefs: {
        ...def.settings.collabPrefs,
        ...(rawSettings.collabPrefs || {}),
        mutedPeers: { ...(rawSettings.collabPrefs?.mutedPeers || {}) },
        peerOverrides: { ...(rawSettings.collabPrefs?.peerOverrides || {}) }
      },
      floatingOrbs: { ...def.settings.floatingOrbs, ...(rawSettings.floatingOrbs || {}) },
      wipLimits: { ...def.settings.wipLimits, ...(rawSettings.wipLimits || {}) },
      experiments: Array.isArray(rawSettings.experiments) ? rawSettings.experiments : []
    },
    reactions: normalizeReactionsMap(raw.reactions),
    metrics: {
      ...def.metrics,
      ...(raw.metrics || {}),
      throughputHistory: Array.isArray(raw.metrics?.throughputHistory) ? raw.metrics.throughputHistory : []
    },
    overviewLayout: {
      ...def.overviewLayout,
      ...(raw.overviewLayout || {}),
      cardOrder: Array.isArray(raw.overviewLayout?.cardOrder) && raw.overviewLayout.cardOrder.length
        ? raw.overviewLayout.cardOrder
        : def.overviewLayout.cardOrder,
      visibleCards: Array.isArray(raw.overviewLayout?.visibleCards)
        ? raw.overviewLayout.visibleCards
        : def.overviewLayout.visibleCards
    },
    cardsConfig: { ...def.cardsConfig },
    notifications: Array.isArray(raw.notifications) ? raw.notifications : [],
    layoutProfiles: Array.isArray(raw.layoutProfiles) && raw.layoutProfiles.length
      ? raw.layoutProfiles
      : def.layoutProfiles,
    kanbanPresets: Array.isArray(raw.kanbanPresets) && raw.kanbanPresets.length
      ? raw.kanbanPresets
      : def.kanbanPresets,
    projects: raw.projects.map(p => migrateProject(p))
  };

  if (raw.cardsConfig && typeof raw.cardsConfig === "object") {
    for (const [k, v] of Object.entries(raw.cardsConfig)) {
      merged.cardsConfig[k] = { ...(def.cardsConfig[k] || {}), ...(v || {}) };
    }
  }

  // Ensure every default card key exists in cardOrder
  for (const cardId of Object.keys(def.cardsConfig)) {
    if (!merged.overviewLayout.cardOrder.includes(cardId)) {
      merged.overviewLayout.cardOrder.push(cardId);
    }
  }

  // Migrate old placeholder repo if present
  if (!merged.settings.githubOwner || merged.settings.githubOwner === "SEU_USUARIO_GITHUB") {
    merged.settings.githubOwner = "DyFuchs";
  }
  if (!merged.settings.githubRepo || merged.settings.githubRepo === "stageos-event-manager") {
    merged.settings.githubRepo = "stageOS";
  }

  return merged;
}

class Store {
  constructor() {
    this.listeners = new Set();
    const params = getParams();
    const isClean = params.get("clean") === "1";
    this.isCleanWindow = isClean;
    this.accounts = loadAccountsRegistry();
    const requestedUid = params.get("uid");
    const account = requestedUid
      ? this.accounts.list.find(a => a.userId === requestedUid) || null
      : (this.accounts.list.find(a => a.userId === this.accounts.activeUserId) || null);
    this.account = account;
    this.userId = account?.userId || null;
    this.isGuestWindow = !this.account;
    this.storage = isClean && !this.account ? sessionStorage : localStorage;
    this.storageKey = this.userId ? STORAGE_PREFIX + this.userId : GUEST_STORAGE_KEY;
    this.state = this.load();
    this.session = buildSession(this.account, this.state.user, isClean);
    this.state.user.userId = this.userId;
    this.metricsTimer = null;
    this.autoPromoteTimer = null;
    this._history = new UndoHistory({ maxEntries: 30, maxBytesPerProject: 8 * 1024 * 1024 });
    this._persistTimer = null;
    this._lastPersistBytes = 0;
    this._lastPersistAt = 0;
    this._quotaFallbackActive = false;
    this._quotaNotified = false;
    this._idbHydrated = false;
    this.migrateLegacyFileFolders();
    this._bindBeforeUnloadFlush();
  }

  _bindBeforeUnloadFlush() {
    if (typeof window === "undefined") return;
    const flushNow = () => {
      if (this._persistTimer) {
        clearTimeout(this._persistTimer);
        this._persistTimer = null;
        this._persistLocalMirror();
        void hybridStorage.saveWorkspace(this.storageKey, this.state);
      }
    };
    window.addEventListener("pagehide", flushNow);
    window.addEventListener("beforeunload", flushNow);
  }

  async hydrateFromIndexedDB() {
    if (this._idbHydrated || !hybridStorage.isSupported() || this.isCleanWindow) {
      this._idbHydrated = true;
      return { hydrated: false };
    }
    this._idbHydrated = true;
    try {
      const idbRec = await hybridStorage.loadWorkspace(this.storageKey);
      const localUpdated = Number(this.state?._localUpdatedAt || 0);
      if (idbRec?.state && Array.isArray(idbRec.state.projects)) {
        const idbUpdated = Number(idbRec.updatedAt || idbRec.state._localUpdatedAt || 0);
        const idbHasMoreData = idbRec.state.projects.length > (this.state.projects?.length || 0);
        if (idbUpdated > localUpdated || (this._quotaFallbackActive && idbHasMoreData)) {
          const migrated = migrateState(idbRec.state);
          this.state = migrated;
          this.migrateLegacyFileFolders();
          this._lastPersistBytes = idbRec.bytes || estimateJsonBytes(this.state);
          this._lastPersistAt = idbUpdated;
          for (const fn of this.listeners) {
            if (typeof fn === "function") {
              try { fn(this.state, false, true); } catch (_) {}
            }
          }
          return { hydrated: true, bytes: this._lastPersistBytes };
        }
      } else if (this.state?.projects?.length) {
        // First migration from localStorage into IndexedDB
        await hybridStorage.saveWorkspace(this.storageKey, this.state);
      }
    } catch (err) {
      console.warn("[Store] IndexedDB hydration warning:", err);
    }
    return { hydrated: false };
  }

  // ==================== ACCOUNTS (LOGIN PERSISTENTE) ====================
  getAccounts() {
    return this.accounts;
  }

  getAccount(userId = this.userId) {
    return this.accounts.list.find(a => a.userId === userId) || null;
  }

  persistAccounts() {
    saveAccountsRegistry(this.accounts);
  }

  createAccount({ name, email = "", color = "#00f0b5", avatar = "" } = {}) {
    const cleanName = String(name || "").trim();
    if (!cleanName) return null;
    const existing = this.accounts.list.find(a => a.name.toLowerCase() === cleanName.toLowerCase() && !a.claimedFromMember);
    if (existing) return existing;
    const account = {
      userId: newId("usr"),
      name: cleanName,
      email: String(email || ""),
      color,
      avatar: String(avatar || ""),
      createdAt: Date.now(),
      lastLoginAt: Date.now()
    };
    this.accounts.list.push(account);
    this.accounts.activeUserId = account.userId;
    this.persistAccounts();
    const carry = this.state;
    this.account = account;
    this.userId = account.userId;
    this.isGuestWindow = false;
    this.storage = localStorage;
    this.storageKey = STORAGE_PREFIX + account.userId;
    const loaded = this.load();
    this.state = loaded;
    if (!this.state.projects.length && carry?.projects?.length) {
      this.state.projects = carry.projects;
      this.state.activeProjectId = carry.activeProjectId;
      this.state.rooms = carry.rooms || [];
    }
    this.state.user = {
      ...(this.state.user || {}),
      userId: account.userId,
      name: account.name,
      email: account.email,
      color: account.color,
      avatar: account.avatar || this.state.user?.avatar || "",
      loggedIn: true
    };
    this.session = buildSession(account, this.state.user, this.isCleanWindow);
    this.state.onboardingDone = true;
    this.save(true);
    return account;
  }

  loginAccount(userId) {
    const account = this.getAccount(userId);
    if (!account) return false;
    this.account = account;
    this.accounts.activeUserId = account.userId;
    account.lastLoginAt = Date.now();
    this.persistAccounts();
    this.userId = account.userId;
    this.isGuestWindow = false;
    this.storage = localStorage;
    this.storageKey = STORAGE_PREFIX + account.userId;
    this.state = this.load();
    this.state.user = {
      ...(this.state.user || {}),
      userId: account.userId,
      name: account.name,
      email: account.email || this.state.user?.email || "",
      color: account.color || this.state.user?.color || "#00f0b5",
      avatar: account.avatar || this.state.user?.avatar || "",
      loggedIn: true
    };
    this.session = buildSession(account, this.state.user, this.isCleanWindow);
    this.save(true);
    return true;
  }

  updateAccountProfile(patch = {}) {
    if (!this.account) return null;
    if (patch.name) this.account.name = String(patch.name).trim() || this.account.name;
    if (patch.email !== undefined) this.account.email = String(patch.email || "");
    if (patch.color) this.account.color = patch.color;
    if (patch.avatar !== undefined) this.account.avatar = String(patch.avatar || "");
    this.persistAccounts();
    this.session.name = this.account.name;
    this.session.email = this.account.email;
    this.session.color = this.account.color;
    this.session.avatar = this.account.avatar;
    return this.account;
  }

  logoutAccount() {
    if (this.account) this.accounts.activeUserId = null;
    this.persistAccounts();
    this.account = null;
    this.userId = null;
    this.isGuestWindow = true;
    this.storage = sessionStorage;
    this.storageKey = GUEST_STORAGE_KEY;
    this.state = createEmptyState();
    this.session = buildSession(null, {}, true);
    this.save(true);
  }

  // ==================== SALAS SALVAS (1 CLIQUE) ====================
  saveRoom(room = {}) {
    const ws = String(room.ws || "").trim();
    const roomName = String(room.room || "").trim();
    if (!ws || !roomName) return null;
    if (!Array.isArray(this.state.rooms)) this.state.rooms = [];
    const key = `${ws}|${roomName}`;
    let entry = this.state.rooms.find(r => `${r.ws}|${r.room}` === key);
    if (!entry) {
      entry = { id: newId("room"), ws, room: roomName };
      this.state.rooms.push(entry);
    }
    Object.assign(entry, {
      name: String(room.name || entry.name || roomName),
      hostId: String(room.hostId || entry.hostId || ""),
      token: String(room.token || entry.token || ""),
      guestToken: String(room.guestToken || entry.guestToken || ""),
      password: room.password !== undefined ? String(room.password || "") : entry.password,
      lastUsedAt: Date.now()
    });
    if (this.state.rooms.length > 30) {
      this.state.rooms = this.state.rooms.sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0)).slice(0, 30);
    }
    this.save(true);
    return entry;
  }

  deleteRoom(roomId) {
    this.state.rooms = (this.state.rooms || []).filter(r => r.id !== roomId);
    this.save(true);
  }

  migrateLegacyFileFolders() {
    for (const proj of this.state.projects || []) {
      if (!Array.isArray(proj.fileFolders)) proj.fileFolders = [];
      (proj.files || []).forEach(f => {
        if (f && f.folderId === undefined) f.folderId = null;
      });
    }
  }

  load() {
    try {
      const raw = this.storage.getItem(this.storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        return migrateState(parsed);
      }
      if (this.storage !== localStorage) {
        const sessionRaw = sessionStorage.getItem(this.storageKey);
        if (sessionRaw) return migrateState(JSON.parse(sessionRaw));
        return createEmptyState();
      }
      // Primeira execução da v1.6: importa a base antiga para a conta ativa.
      if (this.userId) {
        const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
        if (legacy) {
          const migrated = migrateState(JSON.parse(legacy));
          localStorage.setItem(this.storageKey, JSON.stringify(migrated));
          return migrated;
        }
      }
    } catch (e) {
      console.error("Failed loading DB, falling back to clean state:", e);
    }
    return createEmptyState();
  }

  _persistLocalMirror() {
    try {
      const json = JSON.stringify(this.state);
      const bytes = estimateJsonBytes(json);
      this._lastPersistBytes = bytes;
      this._lastPersistAt = Date.now();
      if (bytes <= LOCALSTORAGE_SAFE_LIMIT_BYTES) {
        this.storage.setItem(this.storageKey, json);
        this._quotaFallbackActive = false;
      } else {
        this._quotaFallbackActive = true;
        if (!this._quotaNotified) {
          this._quotaNotified = true;
          window.stageUi?.toast?.("Projeto grande salvo com segurança no IndexedDB local.");
        }
      }
    } catch (e) {
      if (isQuotaError(e)) {
        this._quotaFallbackActive = true;
        if (!this._quotaNotified) {
          this._quotaNotified = true;
          window.stageUi?.toast?.("Limite do localStorage atingido — dados preservados no IndexedDB.");
        }
      } else {
        console.error("Failed persisting DB:", e);
      }
    }
  }

  save(broadcast = true, silent = false) {
    this.state._localUpdatedAt = Date.now();
    // Schedule batched write to avoid synchronous stringify jank on rapid edits
    if (this._persistTimer) clearTimeout(this._persistTimer);
    this._persistTimer = setTimeout(() => {
      this._persistTimer = null;
      this._persistLocalMirror();
      if (hybridStorage.isSupported() && !this.isCleanWindow) {
        void hybridStorage.saveWorkspace(this.storageKey, this.state);
      }
    }, 120);

    for (const fn of this.listeners) {
      if (typeof fn === "function") {
        try {
          fn(this.state, broadcast, silent);
        } catch (err) {
          console.error("[Store listener error]", err);
        }
      }
    }
  }

  async flushPersist() {
    if (this._persistTimer) {
      clearTimeout(this._persistTimer);
      this._persistTimer = null;
    }
    this._persistLocalMirror();
    if (hybridStorage.isSupported() && !this.isCleanWindow) {
      return hybridStorage.saveWorkspace(this.storageKey, this.state);
    }
    return { ok: true };
  }

  getStorageHealth() {
    const active = this.getActiveProject();
    const workspaceBytes = this._lastPersistBytes || estimateJsonBytes(this.state);
    const firestore = active ? assessFirestorePayloadSize(active) : null;
    const undoStats = active ? this._history.getStats(active.id) : { undoCount: 0, redoCount: 0, bytes: 0 };
    return {
      indexedDbSupported: hybridStorage.isSupported(),
      quotaFallbackActive: this._quotaFallbackActive,
      workspaceBytes,
      localStorageLimitBytes: LOCALSTORAGE_SAFE_LIMIT_BYTES,
      lastPersistAt: this._lastPersistAt,
      activeProjectFirestore: firestore,
      undoStats
    };
  }

  async createSnapshot(label = "Snapshot automático", kind = "auto", project = null) {
    const target = project || this.getActiveProject();
    if (!target) return null;
    return hybridStorage.saveSnapshot({
      projectId: target.id,
      projectName: target.name || "Projeto",
      label,
      kind,
      data: target
    });
  }

  async listSnapshots(projectId = null) {
    const targetId = projectId === undefined ? this.getActiveProject()?.id || null : projectId;
    return hybridStorage.listSnapshots(targetId);
  }

  async restoreSnapshot(snapshotId) {
    const snap = await hybridStorage.getSnapshot(snapshotId);
    if (!snap?.data) return { ok: false, reason: "Snapshot não encontrado." };
    const migrated = migrateProject(structuredClone(snap.data));
    const idx = this.state.projects.findIndex((p) => p.id === migrated.id);
    if (idx >= 0) {
      await this.createSnapshot(`Backup pré-restauração (${snap.label})`, "auto", this.state.projects[idx]);
      this.pushUndoSnapshot(`Restaurar snapshot: ${snap.label}`);
      this.state.projects[idx] = migrated;
    } else {
      this.state.projects.unshift(migrated);
    }
    this.state.activeProjectId = migrated.id;
    this.save(true, false);
    await this.flushPersist();
    return { ok: true, project: migrated, label: snap.label };
  }

  async deleteSnapshot(snapshotId) {
    return hybridStorage.deleteSnapshot(snapshotId);
  }

  validateBackup(raw) {
    return validateBackupPayload(raw);
  }

  subscribe(fn) {
    if (typeof fn !== "function") {
      console.warn("[Store] Ignored non-function subscriber:", fn);
      return () => {};
    }
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getActiveProject() {
    if (!this.state.projects.length) return null;
    const proj = this.state.projects.find(p => p.id === this.state.activeProjectId) || this.state.projects[0];
    return proj ? migrateProject(proj) : null;
  }

  getProjectPhases(proj = null) {
    const p = proj || this.getActiveProject();
    if (!p) return structuredClone(DEFAULT_PROJECT_PHASES);
    migrateProject(p);
    return [...p.phases].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  upsertProjectPhase(proj, phase) {
    const p = proj || this.getActiveProject();
    if (!p || !phase) return null;
    migrateProject(p);
    const cleanName = String(phase.name || "").trim();
    if (!cleanName) return null;
    const existing = phase.id ? p.phases.find(x => x.id === phase.id) : null;
    if (existing) {
      const oldName = existing.name;
      existing.name = cleanName;
      if (phase.color) existing.color = phase.color;
      if (phase.order !== undefined) existing.order = Number(phase.order);
      if (oldName !== cleanName) {
        (p.tasks || []).forEach(t => {
          if (t.phase === oldName) t.phase = cleanName;
          if (Array.isArray(t.phases)) t.phases = t.phases.map(x => x === oldName ? cleanName : x);
        });
        (p.finance?.ledger || []).forEach(f => { if (f.phase === oldName) f.phase = cleanName; });
        (p.calendar || []).forEach(ev => { if (ev.phase === oldName) ev.phase = cleanName; });
        (p.notes || []).forEach(n => { if (n.phase === oldName) n.phase = cleanName; });
      }
      this.save(true);
      return existing;
    }
    const created = {
      id: "ph-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      name: cleanName,
      color: phase.color || "#38bdf8",
      order: phase.order !== undefined ? Number(phase.order) : p.phases.length
    };
    p.phases.push(created);
    this.save(true);
    return created;
  }

  deleteProjectPhase(proj, phaseId, fallbackName = "") {
    const p = proj || this.getActiveProject();
    if (!p || !phaseId) return false;
    migrateProject(p);
    const target = p.phases.find(x => x.id === phaseId);
    if (!target) return false;
    p.phases = p.phases.filter(x => x.id !== phaseId);
    if (!p.phases.length) p.phases = structuredClone(DEFAULT_PROJECT_PHASES);
    const nextPhase = fallbackName || p.phases[0]?.name || "Geral";
    (p.tasks || []).forEach(t => {
      if (t.phase === target.name) t.phase = nextPhase;
      if (Array.isArray(t.phases)) t.phases = t.phases.map(x => x === target.name ? nextPhase : x);
    });
    this.save(true);
    return true;
  }

  toggleSidebarFavorite(proj, ref) {
    const p = proj || this.getActiveProject();
    if (!p || !ref?.id) return false;
    if (!Array.isArray(p.sidebarFavorites)) p.sidebarFavorites = [];
    const key = ref.key || `${ref.kind || "item"}:${ref.id}`;
    const idx = p.sidebarFavorites.findIndex(x => (x.key || `${x.kind}:${x.id}`) === key);
    if (idx >= 0) {
      p.sidebarFavorites.splice(idx, 1);
      this.save(true);
      return false;
    }
    p.sidebarFavorites.unshift({
      key,
      kind: ref.kind || "item",
      id: ref.id,
      title: String(ref.title || "Favorito"),
      moduleId: ref.moduleId || "overview",
      icon: ref.icon || "star"
    });
    if (p.sidebarFavorites.length > 20) p.sidebarFavorites = p.sidebarFavorites.slice(0, 20);
    this.save(true);
    return true;
  }

  getActiveProfile() {
    return this.state.layoutProfiles.find(p => p.id === this.state.activeProfileId) || this.state.layoutProfiles[0];
  }

  getActiveAiProfile() {
    const list = this.state.settings?.aiProfiles;
    if (!Array.isArray(list) || !list.length) {
      this.state.settings.aiProfiles = [structuredClone(DEFAULT_STAGEOS_AGENT_PROFILE)];
      this.state.settings.activeAiProfileId = DEFAULT_STAGEOS_AGENT_PROFILE.id;
    }
    return this.state.settings.aiProfiles.find(p => p.id === this.state.settings.activeAiProfileId)
      || this.state.settings.aiProfiles[0];
  }

  loadDemoPack() {
    const demo = migrateProject(createDemoPackProject());
    this.state.projects = [demo];
    this.state.activeProjectId = demo.id;
    this.save(true, false);
  }

  clearProjects() {
    this.state.projects = [];
    this.state.activeProjectId = null;
    this.save(false, false);
  }

  replaceState(nextState, broadcast = false) {
    if (!nextState || !Array.isArray(nextState.projects)) return false;
    const migrated = migrateState(nextState);
    migrated.user = { ...this.state.user };
    migrated.settings = {
      ...migrated.settings,
      ...this.state.settings,
      ...(nextState.settings || {})
    };
    this.state = migrated;
    this.save(broadcast, false);
    return true;
  }

  resetAll() {
    this.state = createEmptyState();
    this._history.clear();
    this.save(true, false);
  }

  // ==================== UNDO / REDO PER PROJECT (MEMORY-BOUNDED) ====================
  pushUndoSnapshot(label = "Alteração") {
    const proj = this.getActiveProject();
    if (!proj) return false;
    return this._history.push(proj.id, label, proj);
  }

  canUndo() {
    const proj = this.getActiveProject();
    if (!proj) return false;
    return this._history.canUndo(proj.id);
  }

  canRedo() {
    const proj = this.getActiveProject();
    if (!proj) return false;
    return this._history.canRedo(proj.id);
  }

  undo() {
    const proj = this.getActiveProject();
    if (!proj) return { ok: false };
    const res = this._history.undo(proj.id, proj);
    if (!res.ok) return { ok: false };

    const idx = this.state.projects.findIndex(p => p.id === proj.id);
    if (idx >= 0) {
      this.state.projects[idx] = migrateProject(res.snapshot);
    }
    this.save(true, false);
    return { ok: true, label: res.label };
  }

  redo() {
    const proj = this.getActiveProject();
    if (!proj) return { ok: false };
    const res = this._history.redo(proj.id, proj);
    if (!res.ok) return { ok: false };

    const idx = this.state.projects.findIndex(p => p.id === proj.id);
    if (idx >= 0) {
      this.state.projects[idx] = migrateProject(res.snapshot);
    }
    this.save(true, false);
    return { ok: true, label: res.label };
  }

  // ==================== 30-DAY TRASH (LIXEIRA) ====================
  moveToTrash(kind, item, label = "") {
    const proj = this.getActiveProject();
    if (!proj || !item) return null;
    if (!Array.isArray(proj.trash)) proj.trash = [];
    const now = Date.now();
    const entry = {
      id: "tr-" + now.toString(36) + "-" + Math.random().toString(36).slice(2, 6),
      kind: String(kind || "item"),
      label: String(label || item.title || item.name || item.desc || "Item"),
      item: structuredClone(item),
      deletedAt: now,
      expiresAt: now + 30 * 24 * 60 * 60 * 1000
    };
    proj.trash.unshift(entry);
    if (proj.trash.length > 200) proj.trash = proj.trash.slice(0, 200);
    return entry;
  }

  restoreFromTrash(trashId) {
    const proj = this.getActiveProject();
    if (!proj || !Array.isArray(proj.trash)) return { ok: false };
    const idx = proj.trash.findIndex(t => t.id === trashId);
    if (idx < 0) return { ok: false };

    this.pushUndoSnapshot(`Restaurar ${proj.trash[idx].label}`);
    const [entry] = proj.trash.splice(idx, 1);
    const data = structuredClone(entry.item);

    switch (entry.kind) {
      case "task":
        proj.tasks = proj.tasks || [];
        proj.tasks.unshift(data);
        break;
      case "crm":
        proj.crm = proj.crm || [];
        proj.crm.unshift(data);
        break;
      case "finance": {
        proj.finance = proj.finance || { ledger: [], workbooks: [] };
        const wb = (proj.finance.workbooks || []).find(w => w.id === proj.finance.activeWorkbookId) || proj.finance.workbooks?.[0];
        const sh = wb?.sheets?.find(s => s.id === proj.finance.activeSheetId) || wb?.sheets?.[0];
        if (sh) sh.rows.unshift(data);
        proj.finance.ledger = proj.finance.ledger || [];
        if (!proj.finance.ledger.some(r => r.id === data.id)) proj.finance.ledger.unshift(data);
        break;
      }
      case "calendar":
        proj.calendar = proj.calendar || [];
        proj.calendar.unshift(data);
        break;
      case "note":
        proj.notes = proj.notes || [];
        proj.notes.unshift(data);
        break;
      case "file":
        proj.files = proj.files || [];
        proj.files.unshift(data);
        break;
      case "tag":
        proj.customTags = proj.customTags || [];
        proj.customTags.push(data);
        break;
      case "rich-template":
        this.state.richTemplates = this.state.richTemplates || [];
        this.state.richTemplates.unshift(data);
        break;
      case "sticky":
        proj.team = proj.team || { board: { nodes: [], edges: [] } };
        proj.team.board = proj.team.board || { nodes: [], edges: [] };
        proj.team.board.nodes.push(data);
        break;
      default:
        break;
    }

    this.save(true, false);
    return { ok: true, entry };
  }

  purgeTrash(trashId = null) {
    const proj = this.getActiveProject();
    if (!proj) return false;
    if (!Array.isArray(proj.trash)) proj.trash = [];
    if (trashId) {
      proj.trash = proj.trash.filter(t => t.id !== trashId);
    } else {
      proj.trash = [];
    }
    this.save(true, false);
    return true;
  }

  // ==================== REACTIONS (JSON-SAFE ARRAYS) ====================
  getReactions(msgId) {
    return this.state.reactions?.[msgId] || {};
  }

  toggleReaction(msgId, emoji, userId, shouldBroadcast = true) {
    if (!msgId || !emoji || !userId) return;
    if (!this.state.reactions) this.state.reactions = {};
    if (!this.state.reactions[msgId]) this.state.reactions[msgId] = {};

    const cur = Array.isArray(this.state.reactions[msgId][emoji])
      ? this.state.reactions[msgId][emoji]
      : [];
    const idx = cur.indexOf(userId);
    if (idx >= 0) {
      cur.splice(idx, 1);
      if (cur.length === 0) delete this.state.reactions[msgId][emoji];
      else this.state.reactions[msgId][emoji] = cur;
      if (Object.keys(this.state.reactions[msgId]).length === 0) {
        delete this.state.reactions[msgId];
      }
    } else {
      cur.push(userId);
      this.state.reactions[msgId][emoji] = cur;
    }

    this.save(false, true);
    if (shouldBroadcast && window.collab?.broadcastReaction) {
      window.collab.broadcastReaction(msgId, emoji, userId);
    }
  }

  // ==================== PERMISSIONS ====================
  roleLevel(role) {
    return { admin: 4, moderator: 3, member: 2, viewer: 1 }[role] || 0;
  }

  canEditMessage(message, userId) {
    if (!message) return false;
    if (message.authorId === userId || message.author === this.session.name) return true;
    const project = this.getActiveProject();
    const member = project?.team?.members?.find(m => m.id === userId || m.name === this.session.name);
    return member?.role === "admin" || member?.role === "moderator";
  }

  canDeleteMessage(message, userId) {
    return this.canEditMessage(message, userId);
  }

  canManageRoles(userId) {
    const project = this.getActiveProject();
    const members = project?.team?.members || [];
    if (!members.length) return true;
    const member = members.find(m => m.id === userId || m.name === this.session.name);
    return member?.role === "admin" || member?.role === "moderator";
  }

  // ==================== METRICS & AUTO-PROMOTE ====================
  aggregateThroughput() {
    const project = this.getActiveProject();
    if (!project || !Array.isArray(project.tasks)) return;

    const currentWeekKey = getISOWeekKey();
    const metrics = this.state.metrics || { throughputHistory: [], lastAggregationWeek: null };
    const weekStart = this.getWeekStartDate(currentWeekKey);
    const weekEnd = new Date(weekStart.getTime() + 7 * 86400000);

    let done = 0;
    const byType = { feature: 0, bug: 0, tech_debt: 0, skill: 0 };

    project.tasks.forEach(t => {
      if (t.doneAt && t.doneAt >= weekStart.getTime() && t.doneAt < weekEnd.getTime()) {
        done++;
        const tags = (t.tags || []).map(tag => String(tag).toLowerCase());
        if (tags.some(tag => ["bug", "fix", "correção", "correcao"].includes(tag))) byType.bug++;
        else if (tags.some(tag => ["tech", "debt", "refator", "refactor", "dívida", "divida"].includes(tag))) byType.tech_debt++;
        else if (tags.some(tag => ["skill", "aprendizado", "learning", "estudo"].includes(tag))) byType.skill++;
        else byType.feature++;
      }
    });

    const existingIdx = metrics.throughputHistory.findIndex(h => h.week === currentWeekKey);
    const entry = { week: currentWeekKey, done, byType };
    if (existingIdx >= 0) {
      metrics.throughputHistory[existingIdx] = entry;
    } else if (done > 0 || metrics.throughputHistory.length > 0) {
      metrics.throughputHistory.push(entry);
    }

    if (metrics.throughputHistory.length > 52) {
      metrics.throughputHistory = metrics.throughputHistory.slice(-52);
    }

    metrics.lastAggregationWeek = currentWeekKey;
    this.state.metrics = metrics;
    this.save(false, true);
  }

  getWeekStartDate(weekKey) {
    const [year, week] = weekKey.split("-W").map(Number);
    const simple = new Date(year, 0, 1 + (week - 1) * 7);
    const dow = simple.getDay();
    const monday = new Date(simple);
    if (dow <= 4) monday.setDate(simple.getDate() - (dow === 0 ? 6 : dow - 1));
    else monday.setDate(simple.getDate() + (8 - dow));
    monday.setHours(0, 0, 0, 0);
    return monday;
  }

  getThroughputHistory(weeks = 12) {
    const metrics = this.state.metrics || { throughputHistory: [] };
    return metrics.throughputHistory.slice(-weeks);
  }

  initMetrics() {
    this.aggregateThroughput();
    this.startAutoPromoteTimer();
    this.scheduleWeeklyAggregation();
  }

  scheduleWeeklyAggregation() {
    const now = new Date();
    const nextSunday = new Date(now);
    const daysUntilSunday = (7 - now.getDay()) % 7;
    nextSunday.setDate(now.getDate() + daysUntilSunday);
    nextSunday.setHours(23, 0, 0, 0);

    let msUntilNextRun = nextSunday.getTime() - now.getTime();
    // Guard against negative/zero timeout (e.g., Sunday past 23:00)
    if (msUntilNextRun <= 1000) {
      msUntilNextRun += 7 * 24 * 60 * 60 * 1000;
    }

    if (this.metricsTimer) clearTimeout(this.metricsTimer);
    this.metricsTimer = setTimeout(() => {
      this.aggregateThroughput();
      this.scheduleWeeklyAggregation();
    }, msUntilNextRun);
  }

  startAutoPromoteTimer() {
    if (this.autoPromoteTimer) clearInterval(this.autoPromoteTimer);
    this.autoPromoteTimer = setInterval(() => this.autoPromoteReview(), 60 * 60 * 1000);
  }

  autoPromoteReview() {
    const settings = this.state.settings;
    if (!settings?.autoPromoteReviewEnabled || !settings?.autoPromoteReviewHours) return;

    const project = this.getActiveProject();
    if (!project || !Array.isArray(project.tasks)) return;

    const cutoff = Date.now() - settings.autoPromoteReviewHours * 60 * 60 * 1000;
    let changed = false;

    project.tasks.forEach(t => {
      if (t.status === "review" && !t.done) {
        const lastReviewEntry = [...(t.columnHistory || [])].reverse().find(h => h.col === "review");
        const enteredAt = lastReviewEntry?.at || t.inProgressAt || t.createdAt;
        if (enteredAt && enteredAt < cutoff) {
          t.done = true;
          t.status = "done";
          t.doneAt = Date.now();
          t.columnHistory = t.columnHistory || [];
          t.columnHistory.push({ col: "done", at: t.doneAt });
          changed = true;
        }
      }
    });

    if (changed) {
      this.aggregateThroughput();
      this.save(true, false);
    }
  }
}

export const store = new Store();
export const subscribe = store.subscribe.bind(store);
export const save = store.save.bind(store);
