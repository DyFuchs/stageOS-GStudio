/**
 * Settings & Profile Module
 * 4 clean balanced tabs:
 *  - Perfil & Geral: Extended User Profile (Bio, Avatar, Socials, Contacts, PIX, GitHub),
 *    Host & Collab Rooms, Appearance/Presets/Zoom, Floating Orb toggle, Module Profiles
 *  - Agentes de IA: Multi-profile AI Agent Manager (Create, Duplicate, Select Active, Delete,
 *    @mention Name, Model, Respond Mode, System Prompt, Group Participation & Per-Group Behavior)
 *  - Atualizações: GitHub owner/repo (DyFuchs/stageOS), manual Check/Download/Install flow, DB Backup/Restore
 *  - Versões: On-demand GitHub Releases viewer with sanitized Markdown & cancellable asset downloads
 */
import { store, DEFAULT_STAGEOS_AGENT_PROFILE } from "../store.js";
import { esc, renderSafeMarkdown, downloadJsonFile } from "../utils/helpers.js";
import { svgIcon, hasIcon } from "../utils/icons.js";
import { fetchShotgunEvents, syncShotgunToProject } from "../utils/shotgun.js";
import { MODULE_CATALOG, COLOR_PRESETS } from "../templates.js";
import { collab } from "../collab.js";
import { buildJoinLink } from "../rooms.js";
import { formatBytes } from "../utils/storage-engine.js";
import { errorLog } from "../utils/error-boundary.js";
import { pwaManager } from "../utils/pwa-manager.js";

let activeSettingsTab = "geral";
let selectedAgentProfileId = null;
let externalAccessState = {
  running: false,
  port: 8787,
  token: "",
  room: "externo",
  localUrl: "",
  lanUrl: "",
  publicUrl: "",
  wsLocalUrl: "",
  localLink: "",
  lanLink: "",
  publicLink: "",
  clientsCount: 0,
  cloudflaredInstalled: true,
  cloudflaredNotice: ""
};

const SOCIAL_TYPES = [
  { id: "instagram", label: "Instagram", placeholder: "https://instagram.com/seuperfil" },
  { id: "linkedin",  label: "LinkedIn",  placeholder: "https://linkedin.com/in/seuperfil" },
  { id: "x",         label: "X (Twitter)", placeholder: "https://x.com/seuperfil" },
  { id: "youtube",   label: "YouTube",   placeholder: "https://youtube.com/@seucanal" },
  { id: "site",      label: "Site",      placeholder: "https://seusite.com.br" },
  { id: "custom",    label: "Personalizado", placeholder: "https://..." }
];

const FALLBACK_DEFAULT_AGENT = {
  id: "agent-stageos",
  name: "StageBot",
  model: "combo1",
  respondMode: "mention",
  instructions: `Você é o StageBot, agente especialista oficial do STAGE//OS.
Você tem acesso de leitura e escrita a todas as abas do aplicativo (Visão Geral, Tarefas/Kanban, Financeiro, CRM, Calendário, Notas, Arquivos, Tags, Equipe e Mensagens).
Suas responsabilidades:
- Consultar dados reais do projeto ativo para responder perguntas e gerar análises precisas.
- Criar e atualizar tarefas, eventos no calendário, contatos no CRM, lançamentos financeiros, notas e até novos projetos completos quando solicitado.
- Manter sua persona consistente, objetiva e proativa.
- Responder sempre no mesmo idioma utilizado pelo usuário.`,
  groups: {}
};

const versionsState = {
  owner: "",
  repo: "",
  releases: [],
  loading: false,
  error: null,
  selectedVersion: null,
  fetchedOnce: false
};

export function setSettingsActiveTab(tab) {
  const valid = ["geral", "agentes", "atualizacoes", "versoes"];
  activeSettingsTab = valid.includes(tab) ? tab : "geral";
}

function getDefaultAgentTemplate() {
  const base = DEFAULT_STAGEOS_AGENT_PROFILE || FALLBACK_DEFAULT_AGENT;
  return {
    id: base.id || "agent-stageos",
    name: base.name || "StageBot",
    model: base.model || store.state.settings?.aiModel || "combo1",
    respondMode: base.respondMode || "mention",
    instructions: base.instructions || FALLBACK_DEFAULT_AGENT.instructions,
    groups: structuredClone(base.groups || {})
  };
}

function ensureUserProfile() {
  const u = store.state.user || (store.state.user = { name: store.session.name || "Produtor(a)", email: "", color: store.session.color || "#00f0b5", loggedIn: false });
  if (typeof u.bio !== "string") u.bio = "";
  if (typeof u.avatar !== "string") u.avatar = "";
  if (!Array.isArray(u.socials)) u.socials = [];
  if (!u.contacts || typeof u.contacts !== "object") u.contacts = { phone: "", whatsapp: "", website: "" };
  if (typeof u.contacts.phone !== "string") u.contacts.phone = "";
  if (typeof u.contacts.whatsapp !== "string") u.contacts.whatsapp = "";
  if (typeof u.contacts.website !== "string") u.contacts.website = "";
  if (typeof u.pixKey !== "string") u.pixKey = "";
  if (typeof u.github !== "string") u.github = "";
  return u;
}

function syncUserProfileToTeam(prevName = null) {
  const u = ensureUserProfile();
  if (!store.session.isTestPeer) {
    store.session.name = u.name || store.session.name || "Produtor(a)";
    store.session.color = u.color || store.session.color || "#00f0b5";
    store.session.email = u.email || "";
    store.session.avatar = u.avatar || "";
  }

  const proj = store.getActiveProject();
  if (!proj) return;
  if (!proj.team) proj.team = { activities: [], board: { nodes: [], edges: [] }, roles: {}, members: [] };
  if (!Array.isArray(proj.team.members)) proj.team.members = [];

  const selfId = store.session.userId || store.session.sessionId || "";
  const lookupNames = [prevName, store.session.name, u.name].filter(Boolean);
  let member = proj.team.members.find(m =>
    (selfId && m.userId === selfId) ||
    (store.session.isTestPeer && m.isLocalOwner) ||
    (store.session.isTestPeer && (lookupNames.includes(m.name) || lookupNames.includes(m.id)))
  );

  const profilePayload = {
    name: store.session.name,
    color: store.session.color,
    email: u.email || "",
    bio: u.bio || "",
    avatar: u.avatar || "",
    socials: structuredClone(u.socials || []),
    contacts: structuredClone(u.contacts || { phone: "", whatsapp: "", website: "" }),
    pixKey: u.pixKey || "",
    github: u.github || ""
  };

  if (member) {
    Object.assign(member, profilePayload);
    if (!member.id) member.id = selfId || store.session.name;
    if (selfId && !member.userId) member.userId = selfId;
    // Cargos nunca são promovidos por editar o perfil: só o Host concede ADM.
    if (collab.isHost && !member.role) member.role = "admin";
  } else {
    proj.team.members.unshift({
      id: selfId || store.session.name,
      userId: selfId,
      claimed: true,
      role: collab.isHost ? "admin" : "member",
      isLocalOwner: Boolean(collab.isHost),
      ...profilePayload
    });
  }

  if (!store.session.isTestPeer && store.account) {
    store.updateAccountProfile({
      name: profilePayload.name,
      email: profilePayload.email,
      color: profilePayload.color,
      avatar: profilePayload.avatar
    });
  }
  // Avatar/bio vão por profile-update (fora do estado), nunca no cursor nem no snapshot.
  collab.broadcastProfile?.();
}

function ensureAiProfiles(settings) {
  if (!Array.isArray(settings.aiProfiles) || !settings.aiProfiles.length) {
    settings.aiProfiles = [getDefaultAgentTemplate()];
  }
  settings.aiProfiles.forEach((p, idx) => {
    if (!p.id) p.id = `agent-${Date.now().toString(36)}-${idx}`;
    if (!p.name) p.name = idx === 0 ? "StageBot" : `Agente ${idx + 1}`;
    if (!p.model) p.model = settings.aiModel || "combo1";
    if (!p.respondMode) p.respondMode = "mention";
    if (typeof p.instructions !== "string") p.instructions = getDefaultAgentTemplate().instructions;
    if (!p.groups || typeof p.groups !== "object") p.groups = {};
  });
  if (!settings.activeAiProfileId || !settings.aiProfiles.some(p => p.id === settings.activeAiProfileId)) {
    settings.activeAiProfileId = settings.aiProfiles[0].id;
  }
  if (!selectedAgentProfileId || !settings.aiProfiles.some(p => p.id === selectedAgentProfileId)) {
    selectedAgentProfileId = settings.activeAiProfileId;
  }
  return settings.aiProfiles;
}

function syncActiveProfileToBotPolicy(settings) {
  const active = (settings.aiProfiles || []).find(p => p.id === settings.activeAiProfileId) || settings.aiProfiles?.[0];
  if (!active) return;
  settings.aiModel = active.model || settings.aiModel || "combo1";
  settings.botPolicy = settings.botPolicy || {};
  settings.botPolicy.botName = active.name || "StageBot";
  settings.botPolicy.autoRespondGeneral = active.respondMode === "always";
  collab.broadcastBotInfo?.();
}

function getAvailableGroupsForAgent() {
  const proj = store.getActiveProject();
  const list = [{ id: "general", name: "Geral da Produção", isGeneral: true }];
  const seen = new Set(["general"]);

  const aiGroups = proj?.aiChat?.groups || [];
  aiGroups.forEach(g => {
    if (g?.id && !seen.has(g.id)) {
      seen.add(g.id);
      list.push({ id: g.id, name: g.name || g.id, isGeneral: false });
    }
  });

  const legacyChats = (proj?.team?.chats || []).filter(c => c.type === "group");
  legacyChats.forEach(c => {
    if (c?.id && !seen.has(c.id)) {
      seen.add(c.id);
      list.push({ id: c.id, name: c.name || c.id, isGeneral: false });
    }
  });

  return list;
}

function renderAvatarPreviewHtml(name, color, avatarUrl, size = 56) {
  const initial = esc((name || "P").trim().slice(0, 2).toUpperCase());
  const bg = esc(color || "#00f0b5");
  if (avatarUrl && /^(https?:\/\/|data:image\/)/i.test(avatarUrl.trim())) {
    return `<img src="${esc(avatarUrl.trim())}" alt="${esc(name || "Avatar")}" style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;border:2px solid ${bg};flex-shrink:0;">`;
  }
  return `<span class="user-avatar" style="width:${size}px;height:${size}px;background:${bg};font-size:${Math.round(size * 0.38)}px;flex-shrink:0;">${initial}</span>`;
}

export function renderSettings(root, ui, appInfo, updaterState = {}) {
  const { settings, layoutProfiles } = store.state;
  const sess = store.session;
  const user = ensureUserProfile();
  const activeProf = store.getActiveProfile();
  const lanHint = appInfo.localIPs?.length
    ? `ws://${appInfo.localIPs[0]}:${appInfo.serverPort || 8787}`
    : `ws://localhost:${appInfo.serverPort || 8787}`;
  const hostJoinLink = appInfo.serverRunning
    ? buildJoinLink({
        ws: lanHint,
        room: appInfo.hostRoom || settings.collabRoom || "sala-producao",
        token: appInfo.participantToken || "",
        password: settings.separateRoomPassword ? "" : (settings.collabPassword || ""),
        hostId: store.session.userId || "",
        name: store.state.user.name || ""
      })
    : "";

  if (!settings.floatingOrbs) settings.floatingOrbs = { taskDock: true, collabHub: true };
  if (!settings.githubOwner) settings.githubOwner = "DyFuchs";
  if (!settings.githubRepo) settings.githubRepo = "stageOS";
  if (!settings.autoBackup || typeof settings.autoBackup !== "object") {
    settings.autoBackup = { enabled: true, intervalMinutes: 30, maxBackups: 10, lastBackupAt: null };
  }
  if (!settings.reminders || typeof settings.reminders !== "object") {
    settings.reminders = { enabled: true, leadMinutes: 30, firedIds: [] };
  }

  const aiProfiles = ensureAiProfiles(settings);
  const activeProjTrashCount = (store.getActiveProject()?.trash || []).length;
  const isTab = (t) => activeSettingsTab === t;

  root.innerHTML = `
    <div class="settings-tabs">
      <nav class="settings-tab-bar" role="tablist">
        <button type="button" class="settings-tab-btn ${isTab("geral") ? "active" : ""}" role="tab" data-tab="geral" aria-selected="${isTab("geral")}">${svgIcon("user", 15)} Perfil &amp; Geral</button>
        <button type="button" class="settings-tab-btn ${isTab("agentes") ? "active" : ""}" role="tab" data-tab="agentes" aria-selected="${isTab("agentes")}">${svgIcon("bot", 15)} Agentes de IA</button>
        <button type="button" class="settings-tab-btn ${isTab("atualizacoes") ? "active" : ""}" role="tab" data-tab="atualizacoes" aria-selected="${isTab("atualizacoes")}">${svgIcon("refresh", 15)} Atualizações &amp; Backups</button>
        <button type="button" class="settings-tab-btn ${isTab("versoes") ? "active" : ""}" role="tab" data-tab="versoes" aria-selected="${isTab("versoes")}">${svgIcon("package", 15)} Versões</button>
      </nav>

      <div class="settings-tab-panels">
        <!-- ==================== PERFIL & GERAL TAB ==================== -->
        <div class="settings-tab-panel ${isTab("geral") ? "active" : ""}" role="tabpanel" data-tab-panel="geral" ${isTab("geral") ? "" : "hidden"}>
          <div class="grid-2">
            <!-- Meu Perfil Completo -->
            <div class="card" style="grid-column:1 / -1;">
              <h3>
                <span style="display:inline-flex;align-items:center;gap:7px;">${svgIcon("user", 16)} Meu Perfil na Equipe</span>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-sm" id="btnOpenShortcutsFromSettings">${svgIcon("keyboard", 13)} Atalhos (?)</button>
                  <button type="button" class="btn btn-sm" id="btnOpenTrashFromSettings">${svgIcon("archive", 13)} Lixeira 30d (${activeProjTrashCount})</button>
                </div>
              </h3>
              <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:14px;padding:12px;border:1px solid var(--border);border-radius:12px;background:rgba(255,255,255,0.02);">
                <div id="setAvatarPreview">${renderAvatarPreviewHtml(sess.name, sess.color, user.avatar, 60)}</div>
                <div style="flex:1;min-width:220px;">
                  <div class="grid-2" style="gap:10px;">
                    <div class="field"><label>Seu Nome</label><input type="text" id="setUserName" value="${esc(sess.name)}" data-collab-id="set-user-name" placeholder="Seu nome completo ou apelido"></div>
                    <div class="field"><label>Cor do Highlight</label><input type="color" id="setUserColor" value="${esc(sess.color)}" style="height:36px;padding:2px;"></div>
                  </div>
                </div>
                <div style="flex:1;min-width:240px;">
                  <div class="field">
                    <label>Foto / Avatar (URL ou imagem local)</label>
                    <div style="display:flex;gap:6px;align-items:center;">
                      <input type="text" id="setUserAvatar" value="${esc(user.avatar)}" placeholder="https://... ou vazio para iniciais">
                      <label class="btn btn-sm" style="cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:5px;" title="Carregar imagem local (até 250KB)">
                        ${svgIcon("upload", 13)} Foto
                        <input type="file" id="setUserAvatarFile" accept="image/*" style="display:none;">
                      </label>
                      ${user.avatar ? `<button type="button" class="btn btn-sm btn-ghost" id="btnClearAvatar" title="Remover foto">${svgIcon("close", 13)}</button>` : ""}
                    </div>
                  </div>
                </div>
              </div>

              <div class="field" style="margin-bottom:12px;">
                <label>Bio / Sobre Você</label>
                <textarea id="setUserBio" rows="3" placeholder="Conte sua função na produção, especialidades, horários ou notas rápidas para a equipe...">${esc(user.bio)}</textarea>
              </div>

              <div class="section-micro"><span>CONTATOS, PIX &amp; GITHUB</span></div>
              <div class="grid-3" style="margin-bottom:12px;">
                <div class="field"><label>E-mail</label><input type="email" id="setUserEmail" value="${esc(user.email || "")}" placeholder="voce@producao.com"></div>
                <div class="field"><label>Telefone</label><input type="text" id="setUserPhone" value="${esc(user.contacts.phone)}" placeholder="(11) 99999-9999"></div>
                <div class="field"><label>WhatsApp</label><input type="text" id="setUserWhatsapp" value="${esc(user.contacts.whatsapp)}" placeholder="5511999999999"></div>
                <div class="field"><label>Site / Portfólio</label><input type="text" id="setUserWebsite" value="${esc(user.contacts.website)}" placeholder="https://seusite.com"></div>
                <div class="field"><label>Chave PIX</label><input type="text" id="setUserPix" value="${esc(user.pixKey)}" placeholder="CPF, e-mail, telefone ou chave aleatória"></div>
                <div class="field"><label>GitHub</label><input type="text" id="setUserGithub" value="${esc(user.github)}" placeholder="@usuario ou https://github.com/usuario"></div>
              </div>

              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
                <div class="section-micro" style="margin:0;"><span>REDES SOCIAIS &amp; LINKS (${user.socials.length})</span></div>
                <button type="button" class="btn btn-sm btn-neon" id="btnAddSocialLink">+ Adicionar Rede/Link</button>
              </div>
              <div id="setSocialsList" style="display:flex;flex-direction:column;gap:8px;"></div>
            </div>

            <!-- Host & Salas Colaborativas -->
            <div class="card">
              <h3 style="justify-content:flex-start;">${svgIcon("radio", 15)} Host &amp; Salas Colaborativas</h3>
              <div class="info-banner" style="margin-bottom:12px;display:flex;flex-direction:column;gap:7px;">
                ${appInfo.serverRunning ? `
                  <div><strong>Host ativo!</strong> Envie um único link para a equipe — ele já leva endereço, sala e token.</div>
                  <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                    <input type="text" id="hostJoinLink" class="mono" readonly value="${esc(hostJoinLink)}"
                      style="flex:1 1 240px;font-size:11px;padding:6px 8px;min-width:0;">
                    <button type="button" class="btn btn-sm btn-neon" id="btnCopyHostLink">${svgIcon("copy", 12)} Copiar Link</button>
                  </div>
                  <div style="font-size:11px;color:var(--muted);">
                    Sala <span class="mono">${esc(appInfo.hostRoom)}</span> • token de convite incluído.
                    <button type="button" class="btn btn-sm btn-ghost" id="btnShowHostTokens" style="padding:1px 7px;font-size:10.5px;">Ver tokens</button>
                  </div>
                  <div id="hostTokensBox" style="display:none;font-size:11px;line-height:1.6;">
                    Participante: <span class="mono">${esc(appInfo.participantToken || "")}</span><br>
                    Host: <span class="mono">${esc(appInfo.hostToken || "")}</span>
                  </div>
                ` : `<strong>Testar no mesmo PC:</strong> 1) Crie um projeto e clique em <em>Hospedar Sala</em>. 2) Clique em <em>Janela 2 (Zerada)</em>. 3) Entre com sua conta ou use o link exibido aqui.`}
              </div>
              <div class="grid-2" style="margin-bottom:12px;">
                <div class="field"><label>Nome da Sala</label><input type="text" id="setRoom" value="${esc(settings.collabRoom)}" placeholder="sala-producao"></div>
                <div class="field"><label>Senha da Sala</label><input type="text" id="setPass" value="${esc(settings.collabPassword || "")}" placeholder="Opcional"></div>
              </div>
              <div class="toolbar-group">
                <button type="button" class="btn btn-neon btn-sm" id="btnToggleHost">${appInfo.serverRunning ? `${svgIcon("stop", 13)} Parar Host` : `${svgIcon("play", 13)} Hospedar Sala (Este PC)`}</button>
                <button type="button" class="btn btn-sm" id="btnOpenJoinModal">${svgIcon("zap", 13)} Entrar em Outra Sala</button>
                <button type="button" class="btn btn-sm" id="btnOpenSecondWin">${svgIcon("windows", 13)} Janela 2 (Zerada)</button>
              </div>
              <p style="font-size:11.5px;color:var(--muted);margin:10px 0 0;">
                Dica: o tempo de expiração do Highlight fica no menu flutuante <strong>Acesso Rápido</strong>.
              </p>
            </div>

            <!-- Aparência, Presets de Cores, Zoom, Tela & Lembretes -->
            <div class="card">
              <h3 style="justify-content:flex-start;">${svgIcon("palette", 15)} Aparência, Cores, Fonte &amp; Lembretes</h3>
              <div class="grid-3" style="margin-bottom:10px;">
                <div class="field"><label>Modo</label>
                  <select id="setTheme">
                    <option value="dark" ${settings.theme === "dark" ? "selected" : ""}>Dark Minimalista Neon</option>
                    <option value="light" ${settings.theme === "light" ? "selected" : ""}>Light Claro</option>
                  </select>
                </div>
                <div class="field"><label>Modo de Tela</label>
                  <select id="setScreenMode">
                    <option value="windowed" ${settings.screenMode === "windowed" ? "selected" : ""}>Janela Padrão (1380×880)</option>
                    <option value="fullscreen" ${settings.screenMode === "fullscreen" ? "selected" : ""}>Tela Cheia (Fullscreen)</option>
                    <option value="compact" ${settings.screenMode === "compact" ? "selected" : ""}>Compacto (960×680)</option>
                  </select>
                </div>
                <div class="field"><label>Densidade da Interface</label>
                  <select id="setDensity">
                    <option value="compact" ${settings.density === "compact" ? "selected" : ""}>Compacta</option>
                    <option value="default" ${(!settings.density || settings.density === "default") ? "selected" : ""}>Padrão</option>
                    <option value="comfortable" ${settings.density === "comfortable" ? "selected" : ""}>Confortável</option>
                  </select>
                </div>
              </div>
              <div class="field" style="margin-bottom:12px;">
                <label>Preset de Cores do Tema</label>
                <div class="preset-swatch-grid">
                  ${COLOR_PRESETS.map(pr => `
                    <button type="button" class="preset-pill ${(settings.colorPreset || "cyber-mint") === pr.id ? "active" : ""}" data-preset-pick="${pr.id}">
                      <span class="preset-dot" style="background:linear-gradient(135deg,${pr.c1},${pr.c2});"></span>
                      ${esc(pr.name)}
                    </button>
                  `).join("")}
                </div>
              </div>
              <div class="grid-2" style="margin-bottom:12px;">
                <div class="field">
                  <label>Fonte: <strong class="mono" id="lblFontVal">${settings.fontSize}px</strong></label>
                  <input type="range" id="setFontSize" min="12" max="18" step="1" value="${settings.fontSize}">
                </div>
                <div class="field">
                  <label>Zoom: <strong class="mono" id="lblZoomVal">${Math.round(settings.zoom * 100)}%</strong></label>
                  <input type="range" id="setZoom" min="0.8" max="1.4" step="0.05" value="${settings.zoom}">
                </div>
              </div>

              <div class="section-micro"><span>ACESSO RÁPIDO &amp; LEMBRETES NATIVOS</span></div>
              <div style="display:flex;flex-direction:column;gap:6px;">
                <label style="display:flex;justify-content:space-between;align-items:center;padding:7px 10px;border:1px solid var(--border);border-radius:8px;cursor:pointer;">
                  <span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("zap", 13)} Bolinha Flutuante (Acesso Rápido &amp; Hub)</span>
                  <input type="checkbox" id="setOrbCollabHub" ${settings.floatingOrbs.collabHub !== false ? "checked" : ""}>
                </label>
                <label style="display:flex;justify-content:space-between;align-items:center;padding:7px 10px;border:1px solid var(--border);border-radius:8px;cursor:pointer;">
                  <span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("bell", 13)} Lembretes &amp; Notificações Nativas do SO</span>
                  <input type="checkbox" id="setRemindersEnabled" ${settings.reminders.enabled !== false ? "checked" : ""}>
                </label>
                <label style="display:flex;justify-content:space-between;align-items:center;padding:7px 10px;border:1px solid var(--border);border-radius:8px;cursor:pointer;">
                  <span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("volume", 13)} Som sutil de notificações/mensagens</span>
                  <input type="checkbox" id="setSoundEnabled" ${settings.soundEnabled !== false ? "checked" : ""}>
                </label>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border:1px solid var(--border);border-radius:8px;">
                  <span style="font-size:12px;color:var(--muted);display:inline-flex;align-items:center;gap:5px;">${svgIcon("clock", 13)} Antecedência padrão</span>
                  <div style="display:flex;align-items:center;gap:6px;">
                    <select id="setReminderLead" style="width:130px;font-size:12px;padding:4px 26px 4px 8px;">
                      ${[5, 15, 30, 60, 120].map(m => `<option value="${m}" ${Number(settings.reminders.leadMinutes || 30) === m ? "selected" : ""}>${m} min antes</option>`).join("")}
                    </select>
                    <button type="button" class="btn btn-sm btn-ghost" id="btnTestReminder" title="Testar notificação nativa">${svgIcon("bell", 12)} Testar</button>
                  </div>
                </div>
              </div>
            </div>

            <!-- Acesso Externo (navegador / celular) -->
            <div class="card" id="externalAccessCard" style="grid-column:1 / -1;">
              <h3>
                <span style="display:inline-flex;align-items:center;gap:7px;">${svgIcon("globe", 15)} Acesso Externo (navegador / celular)</span>
                <span class="chip ${externalAccessState.running ? "chip-cyan" : ""}" id="extStatusBadge">
                  <span style="width:7px;height:7px;border-radius:50%;background:${externalAccessState.running ? "#22c55e" : "#64748b"};display:inline-block;"></span>
                  ${externalAccessState.running ? "Online" : "Offline"}
                </span>
              </h3>
              <p style="font-size:12px;color:var(--muted);margin:0 0 10px;">
                Um único servidor (porta 8787) serve o app, o tempo real e os arquivos. O celular entra pelo link público do Cloudflared ou pela rede local, com layout mobile e login próprio.
              </p>
              <div class="toolbar-group" style="margin-bottom:10px;flex-wrap:wrap;">
                <button type="button" class="btn ${externalAccessState.running ? "btn-danger" : "btn-neon"} btn-sm" id="btnToggleExternalAccess">
                  ${externalAccessState.running ? `${svgIcon("stop", 13)} Desligar Acesso Externo` : `${svgIcon("play", 13)} Ligar Acesso Externo`}
                </button>
                <button type="button" class="btn btn-sm btn-ghost" id="btnRefreshExternalStatus">${svgIcon("refresh", 13)} Atualizar</button>
              </div>
              <div id="extAccessDetails"></div>

              <div class="section-micro" style="margin-top:12px;"><span>GOOGLE DRIVE (BACKUP OPCIONAL)</span></div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:7px;font-size:12px;">
                <span id="driveStatusText">Verificando…</span>
                <button type="button" class="btn btn-sm btn-ghost" id="btnDriveConnect">Conectar Google Drive</button>
              </div>
              <div class="grid-2" style="gap:8px;margin-bottom:7px;">
                <div class="field"><label>Client ID (Google Cloud)</label><input type="text" id="driveClientId" placeholder="...apps.googleusercontent.com" autocomplete="off"></div>
                <div class="field"><label>Client Secret (opcional p/ app desktop)</label><input type="password" id="driveClientSecret" placeholder="••••" autocomplete="off"></div>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
                <span style="font-size:10.5px;color:var(--muted);">Redirect: <span class="mono">http://127.0.0.1:4788/oauth2/callback</span> • escopo drive.file</span>
                <button type="button" class="btn btn-sm" id="btnDriveSaveConfig">Salvar credenciais</button>
              </div>

              <div class="section-micro" style="margin-top:12px;"><span>CONTAS DE ACESSO (LOGIN NO NAVEGADOR)</span></div>
              <div style="font-size:11.5px;color:var(--muted);margin-bottom:6px;">
                O link de convite já autentica. As contas servem para entrar sem link (ex.: atalho no celular).
              </div>
              <div id="extUsersList" style="display:flex;flex-direction:column;gap:5px;margin-bottom:8px;"></div>
              <div class="grid-2" style="gap:8px;">
                <div class="field"><label>Usuário</label><input type="text" id="extNewUser" placeholder="ex: equipe" autocomplete="off"></div>
                <div class="field"><label>Senha (mín. 6)</label><input type="password" id="extNewPass" placeholder="••••••" autocomplete="new-password"></div>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <label style="display:flex;align-items:center;gap:7px;font-size:12px;cursor:pointer;">
                  <input type="checkbox" id="setSeparatePassword" ${settings.separateRoomPassword ? "checked" : ""}>
                  Senha da sala separada do link (não incluir no link)
                </label>
                <button type="button" class="btn btn-sm btn-neon" id="btnExtCreateUser">${svgIcon("plus", 12)} Criar conta</button>
              </div>
            </div>

            <!-- Integração Shotgun Smartboard API -->
            <div class="card" style="grid-column:1 / -1;">
              <h3>
                <span style="display:inline-flex;align-items:center;gap:7px;">${svgIcon("ticket", 15)} Integração Shotgun (Smartboard API)</span>
                <span class="chip chip-cyan">Bilheteria • Lotes • CRM</span>
              </h3>
              <p style="font-size:12px;color:var(--muted);margin:0 0 12px;">
                Configure sua chave da API Smartboard da Shotgun e o Organizer ID para puxar eventos, lotes, vendas e compradores diretamente para o Financeiro e CRM.
              </p>
              <div class="grid-2" style="margin-bottom:10px;">
                <div class="field">
                  <label>Shotgun API Key</label>
                  <div style="display:flex;gap:6px;align-items:center;">
                    <input type="password" id="setShotgunKey" value="${esc(settings.shotgunApiKey || "")}" placeholder="Cole sua API Key da Shotgun...">
                    <button type="button" class="btn btn-sm btn-ghost" id="btnToggleShotgunKey" title="Mostrar/ocultar chave">${svgIcon("eye", 14)}</button>
                  </div>
                </div>
                <div class="field">
                  <label>Shotgun Organizer ID (opcional se JWT)</label>
                  <input type="text" id="setShotgunOrg" value="${esc(settings.shotgunOrganizerId || "")}" placeholder="Ex: 262145">
                </div>
              </div>
              <div class="toolbar-group">
                <button type="button" class="btn btn-sm btn-neon" id="btnTestSyncShotgun">${svgIcon("refresh", 13)} Testar &amp; Sincronizar Eventos Shotgun</button>
                <span id="shotgunStatusMsg" style="font-size:12px;color:var(--muted);"></span>
              </div>
              <div id="shotgunEventsList" style="display:flex;flex-direction:column;gap:6px;margin-top:10px;"></div>
            </div>

            <!-- Perfis de Organização de Módulos -->
            <div class="card" style="grid-column:1 / -1;">
              <h3>
                <span style="display:inline-flex;align-items:center;gap:7px;">${svgIcon("puzzle", 15)} Perfis de Organização de Módulos</span>
                <button type="button" class="btn btn-sm" id="btnNewProfile">${svgIcon("plus", 13)} Novo Perfil</button>
              </h3>
              <div class="field" style="margin-bottom:10px;max-width:340px;">
                <label>Perfil Ativo</label>
                <select id="setProfSelect">
                  ${layoutProfiles.map(p => `<option value="${esc(p.id)}" ${p.id === activeProf.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}
                </select>
              </div>
              <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:8px;">
                ${MODULE_CATALOG.map(m => {
                  const enabled = activeProf.modules.includes(m.id);
                  const isSettings = m.id === "settings";
                  const modIconHtml = hasIcon(m.icon) ? svgIcon(m.icon, 14) : esc(m.icon || "");
                  return `
                    <label style="display:flex;justify-content:space-between;align-items:center;padding:7px 10px;border:1px solid var(--border);border-radius:8px;cursor:pointer;">
                      <span style="display:inline-flex;align-items:center;gap:7px;">${modIconHtml} ${esc(m.label)}</span>
                      <input type="checkbox" data-pmod="${m.id}" ${enabled ? "checked" : ""} ${isSettings ? "disabled" : ""}>
                    </label>
                  `;
                }).join("")}
              </div>
            </div>
          </div>
        </div>

        <!-- ==================== AGENTES DE IA TAB ==================== -->
        <div class="settings-tab-panel ${isTab("agentes") ? "active" : ""}" role="tabpanel" data-tab-panel="agentes" ${isTab("agentes") ? "" : "hidden"}>
          <div class="card" style="margin-bottom:14px;">
            <h3 style="justify-content:flex-start;">${svgIcon("link", 15)} Conexão do Provedor de IA</h3>
            <div class="grid-3" style="align-items:end;">
              <div class="field"><label>Endpoint OpenAI-Compatible</label><input type="text" id="setAiEndpoint" value="${esc(settings.aiEndpoint || "http://localhost:20128/api/v1/chat/completions")}" placeholder="http://localhost:20128/api/v1/chat/completions"></div>
              <div class="field"><label>API Key (opcional)</label><input type="password" id="setAiApiKey" value="${esc(settings.aiApiKey || "")}" placeholder="sk-..."></div>
              <div class="field">
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;padding:8px 10px;border:1px solid var(--border);border-radius:9px;text-transform:none;font-family:var(--font-sans);font-size:12.5px;color:var(--text);">
                  <input type="checkbox" id="setAiShowReasoning" ${settings.aiShowReasoning !== false ? "checked" : ""}> Exibir raciocínio do modelo
                </label>
              </div>
            </div>
          </div>

          <div class="grid-2" style="grid-template-columns:minmax(240px, 310px) minmax(0, 1fr);align-items:start;">
            <!-- Lista de Perfis de Agentes -->
            <div class="card">
              <h3>
                <span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("bot", 15)} Perfis de Agentes (${aiProfiles.length})</span>
                <button type="button" class="btn btn-sm btn-neon" id="btnNewAgentProfile">${svgIcon("plus", 13)} Novo</button>
              </h3>
              <div id="agentProfilesList" style="display:flex;flex-direction:column;gap:7px;"></div>
            </div>

            <!-- Editor do Perfil Selecionado -->
            <div class="card" id="agentProfileEditorCard"></div>
          </div>
        </div>

        <!-- ==================== ATUALIZAÇÕES & BACKUPS TAB ==================== -->
        <div class="settings-tab-panel ${isTab("atualizacoes") ? "active" : ""}" role="tabpanel" data-tab-panel="atualizacoes" ${isTab("atualizacoes") ? "" : "hidden"}>
          <div class="grid-2">
            <div class="card">
              <h3 style="justify-content:flex-start;">${svgIcon("refresh", 15)} Atualizações (GitHub Releases)</h3>
              <div style="padding:12px;border:1px solid var(--border);border-radius:10px;margin-bottom:12px;background:rgba(0,0,0,0.18);">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                  <strong>Versão Instalada: <span class="mono c-cyan">v${esc(appInfo.version)}</span></strong>
                  <label style="font-size:12px;display:flex;align-items:center;gap:6px;cursor:pointer;">
                    <input type="checkbox" id="setAutoUpd" ${settings.autoUpdate ? "checked" : ""}> Verificar ao iniciar
                  </label>
                </div>
                <div style="font-size:12.5px;color:var(--muted);margin-bottom:10px;" id="updMsg">
                  ${esc(updaterState.message || "Pronto para verificar atualizações no GitHub.")}
                </div>
                ${updaterState.state === "downloading" ? `
                  <div class="progress-track" style="margin-bottom:10px;">
                    <div class="progress-fill" style="width:${Math.min(100, Math.round(updaterState.percent || 0))}%;"></div>
                  </div>
                ` : ""}
                <div class="toolbar-group">
                  <button type="button" class="btn btn-sm btn-neon" id="btnCheckUpd">${svgIcon("refresh", 13)} Procurar Atualizações</button>
                  ${updaterState.state === "available" ? `
                    <button type="button" class="btn btn-sm" id="btnDownloadUpd">${svgIcon("download", 13)} Baixar v${esc(updaterState.version || "")}</button>
                    <button type="button" class="btn btn-sm btn-ghost" id="btnGoVersions">${svgIcon("package", 13)} Ver Notas</button>
                  ` : ""}
                  ${updaterState.state === "downloaded" ? `
                    <button type="button" class="btn btn-sm btn-neon" id="btnInstallUpd">${svgIcon("zap", 13)} Opções de Instalação</button>
                  ` : ""}
                </div>
                <p style="font-size:11px;color:var(--muted);margin:10px 0 0;">
                  Política segura: nenhum download ou instalação ocorre sem sua confirmação explícita.
                </p>
              </div>

              <div class="grid-2" style="margin-bottom:10px;">
                <div class="field"><label>GitHub Owner</label><input type="text" id="setGhOwner" value="${esc(settings.githubOwner)}"></div>
                <div class="field"><label>GitHub Repositório</label><input type="text" id="setGhRepo" value="${esc(settings.githubRepo)}"></div>
              </div>

              ${updaterState.releaseNotes ? `
                <div class="section-micro"><span>NOVIDADES DA VERSÃO ${esc(updaterState.version || "")}</span></div>
                <div class="version-body" style="max-height:200px;overflow:auto;">${renderSafeMarkdown(updaterState.releaseNotes)}</div>
              ` : ""}
            </div>

            <div class="card">
              <h3 style="justify-content:flex-start;">${svgIcon("database", 15)} Banco de Dados &amp; Backup Automático</h3>
              <p style="color:var(--muted);font-size:12.5px;margin:0 0 12px;">
                Seus projetos ficam salvos localmente. Exporte JSON manualmente ou use backups rotativos automáticos.
              </p>
              <div class="toolbar-group" style="margin-bottom:14px;">
                <button type="button" class="btn btn-sm btn-neon" id="btnDuplicateProject">${svgIcon("duplicate", 13)} Duplicar Projeto Ativo</button>
                <button type="button" class="btn btn-sm" id="btnLoadDemo">${svgIcon("package", 13)} Pacote Demo</button>
                <button type="button" class="btn btn-sm" id="btnExportDb">${svgIcon("download", 13)} Exportar JSON</button>
                <button type="button" class="btn btn-sm" id="btnImportDb">${svgIcon("upload", 13)} Importar JSON</button>
                <button type="button" class="btn btn-sm btn-danger" id="btnResetDb">${svgIcon("trash", 13)} Zerar Tudo</button>
              </div>

              <div class="section-micro"><span>BACKUP AUTOMÁTICO LOCAL AGENDADO</span></div>
              <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:10px;">
                <label class="hub-row" style="cursor:pointer;">
                  <span>Ativar backup rotativo local</span>
                  <input type="checkbox" id="setAutoBakEnabled" ${settings.autoBackup.enabled !== false ? "checked" : ""}>
                </label>
                <div class="grid-2" style="gap:8px;">
                  <div class="field">
                    <label>Intervalo</label>
                    <select id="setAutoBakInterval">
                      ${[15, 30, 60, 180].map(m => `<option value="${m}" ${Number(settings.autoBackup.intervalMinutes || 30) === m ? "selected" : ""}>A cada ${m} min</option>`).join("")}
                    </select>
                  </div>
                  <div class="field">
                    <label>Máximo retido</label>
                    <select id="setAutoBakMax">
                      ${[5, 10, 20].map(n => `<option value="${n}" ${Number(settings.autoBackup.maxBackups || 10) === n ? "selected" : ""}>Últimos ${n}</option>`).join("")}
                    </select>
                  </div>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span style="font-size:11px;color:var(--muted);" id="lblLastBak">
                    ${settings.autoBackup.lastBackupAt ? `Último: ${esc(new Date(settings.autoBackup.lastBackupAt).toLocaleString("pt-BR"))}` : "Nenhum backup automático registrado."}
                  </span>
                  <div style="display:flex;gap:6px;">
                    <button type="button" class="btn btn-sm btn-neon" id="btnBackupNow">${svgIcon("save", 13)} Backup Agora</button>
                    <button type="button" class="btn btn-sm btn-ghost" id="btnRefreshBackups" title="Atualizar lista">${svgIcon("refresh", 13)}</button>
                  </div>
                </div>
              </div>
              <div id="autoBackupList" style="display:flex;flex-direction:column;gap:5px;max-height:170px;overflow-y:auto;"></div>

              <div class="section-micro" style="margin-top:14px;"><span>COFRE DE SNAPSHOTS VERSIONADOS (INDEXEDDB)</span></div>
              <p style="color:var(--muted);font-size:12px;margin:0 0 8px;">
                Snapshots automáticos são criados antes de importações em massa e restaurações. Você também pode criar pontos manuais a qualquer momento.
              </p>
              <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
                <input type="text" id="snapLabelInput" placeholder="Nome do ponto de restauração (opcional)..." style="flex:1;min-width:180px;">
                <button type="button" class="btn btn-sm btn-neon" id="btnCreateSnapshot">${svgIcon("save", 13)} Criar Snapshot</button>
              </div>
              <div id="snapshotVaultList" style="display:flex;flex-direction:column;gap:6px;max-height:190px;overflow-y:auto;"></div>
            </div>

            <!-- Diagnóstico & Saúde do Sistema -->
            <div class="card" style="grid-column:1 / -1;" id="systemDiagCard">
              <h3>
                <span style="display:inline-flex;align-items:center;gap:7px;">${svgIcon("heart-pulse", 15)} Diagnóstico, Armazenamento &amp; Modo Offline (PWA)</span>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-sm btn-neon" id="btnInstallPwaSettings">${svgIcon("download", 13)} Instalar App (PWA)</button>
                  <button type="button" class="btn btn-sm" id="btnExportDiagnostics">${svgIcon("file-text", 13)} Exportar Diagnóstico</button>
                  <button type="button" class="btn btn-sm" id="btnPingAgentApi">${svgIcon("refresh", 13)} Testar Agent HTTP API</button>
                  <button type="button" class="btn btn-sm btn-danger" id="btnCleanNotifAndTrash">${svgIcon("trash", 13)} Limpar Lidas &amp; Lixeira</button>
                </div>
              </h3>
              <div id="systemDiagBody"></div>
            </div>
          </div>
        </div>

        <!-- ==================== VERSÕES TAB ==================== -->
        <div class="settings-tab-panel ${isTab("versoes") ? "active" : ""}" role="tabpanel" data-tab-panel="versoes" ${isTab("versoes") ? "" : "hidden"}>
          <div id="versions-tab-content">
            <div class="versions-loading">Selecione a aba Versões para carregar os releases do GitHub...</div>
          </div>
        </div>
      </div>
    </div>
  `;

  // ==================== SOCIAL LINKS RENDERER ====================
  function renderSocialsList() {
    const box = root.querySelector("#setSocialsList");
    if (!box) return;
    if (!user.socials.length) {
      box.innerHTML = `<div style="font-size:12px;color:var(--muted);padding:8px 10px;border:1px dashed var(--border);border-radius:9px;">Nenhuma rede social adicionada. Clique em <strong>+ Adicionar Rede/Link</strong> para incluir Instagram, LinkedIn, X, YouTube, Site ou links personalizados.</div>`;
      return;
    }
    box.innerHTML = user.socials.map((soc, idx) => {
      const typeInfo = SOCIAL_TYPES.find(t => t.id === soc.type) || SOCIAL_TYPES[SOCIAL_TYPES.length - 1];
      return `
        <div style="display:grid;grid-template-columns:150px 150px minmax(0,1fr) auto;gap:8px;align-items:center;" data-soc-row="${idx}">
          <select data-soc-type="${idx}">
            ${SOCIAL_TYPES.map(t => `<option value="${t.id}" ${(soc.type || "custom") === t.id ? "selected" : ""}>${esc(t.label)}</option>`).join("")}
          </select>
          <input type="text" data-soc-label="${idx}" value="${esc(soc.label || typeInfo.label)}" placeholder="Rótulo">
          <input type="text" data-soc-url="${idx}" value="${esc(soc.url || "")}" placeholder="${esc(typeInfo.placeholder)}">
          <button type="button" class="btn btn-sm btn-ghost" data-soc-rm="${idx}" title="Remover link">✕</button>
        </div>
      `;
    }).join("");

    box.querySelectorAll("[data-soc-type]").forEach(sel => {
      sel.onchange = () => {
        const idx = Number(sel.dataset.socType);
        const tInfo = SOCIAL_TYPES.find(t => t.id === sel.value) || SOCIAL_TYPES[5];
        const prevInfo = SOCIAL_TYPES.find(t => t.id === user.socials[idx].type);
        user.socials[idx].type = sel.value;
        if (!user.socials[idx].label || (prevInfo && user.socials[idx].label === prevInfo.label)) {
          user.socials[idx].label = tInfo.id === "custom" ? "" : tInfo.label;
        }
        syncUserProfileToTeam();
        store.save(true, true);
        renderSocialsList();
      };
    });
    box.querySelectorAll("[data-soc-label]").forEach(inp => {
      inp.oninput = () => {
        const idx = Number(inp.dataset.socLabel);
        user.socials[idx].label = inp.value;
        syncUserProfileToTeam();
        store.save(true, true);
      };
    });
    box.querySelectorAll("[data-soc-url]").forEach(inp => {
      inp.oninput = () => {
        const idx = Number(inp.dataset.socUrl);
        user.socials[idx].url = inp.value.trim();
        syncUserProfileToTeam();
        store.save(true, true);
      };
    });
    box.querySelectorAll("[data-soc-rm]").forEach(btn => {
      btn.onclick = () => {
        user.socials.splice(Number(btn.dataset.socRm), 1);
        syncUserProfileToTeam();
        store.save(true, true);
        renderSocialsList();
      };
    });
  }
  renderSocialsList();

  // ==================== AI AGENTS TAB RENDERER ====================
  function renderAgentsTab() {
    const listEl = root.querySelector("#agentProfilesList");
    const editorEl = root.querySelector("#agentProfileEditorCard");
    if (!listEl || !editorEl) return;

    const profiles = ensureAiProfiles(settings);
    const current = profiles.find(p => p.id === selectedAgentProfileId) || profiles[0];
    selectedAgentProfileId = current.id;
    const isActive = settings.activeAiProfileId === current.id;
    const groups = getAvailableGroupsForAgent();

    listEl.innerHTML = profiles.map(p => {
      const act = settings.activeAiProfileId === p.id;
      const sel = current.id === p.id;
      return `
        <button type="button" class="ai-agent-tab ${sel ? "active" : ""}" data-agent-pick="${esc(p.id)}" style="border:1px solid ${sel ? "var(--neon-cyan)" : "var(--border)"};">
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:6px;">
              <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">@${esc(p.name)}</strong>
              ${act ? `<span class="chip chip-cyan" style="font-size:9.5px;padding:1px 6px;display:inline-flex;align-items:center;gap:3px;">${svgIcon("star", 10)} Ativo</span>` : ""}
            </div>
            <div style="font-size:11px;color:var(--muted);margin-top:2px;display:flex;gap:6px;flex-wrap:wrap;">
              <span class="mono">${esc(p.model || "combo1")}</span>
              <span>•</span>
              <span>${p.respondMode === "always" ? "Responder sempre" : "Somente @menção"}</span>
            </div>
          </div>
        </button>
      `;
    }).join("");

    listEl.querySelectorAll("[data-agent-pick]").forEach(btn => {
      btn.onclick = () => {
        selectedAgentProfileId = btn.dataset.agentPick;
        renderAgentsTab();
      };
    });

    editorEl.innerHTML = `
      <h3>
        <span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("bot", 15)} Perfil: @${esc(current.name)}</span>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          ${isActive
            ? `<span class="chip chip-cyan" style="display:inline-flex;align-items:center;gap:4px;">${svgIcon("star", 11)} Perfil Ativo</span>`
            : `<button type="button" class="btn btn-sm btn-neon" id="btnActivateAgent">${svgIcon("star", 12)} Selecionar Ativo</button>`}
          <button type="button" class="btn btn-sm" id="btnDuplicateAgent">${svgIcon("duplicate", 12)} Duplicar</button>
          <button type="button" class="btn btn-sm btn-danger" id="btnDeleteAgent">${svgIcon("trash", 12)} Excluir</button>
        </div>
      </h3>

      <div class="grid-3" style="margin-bottom:12px;">
        <div class="field">
          <label>Nome do Agente (chamado por @)</label>
          <input type="text" id="agName" value="${esc(current.name)}" placeholder="Ex: StageBot">
        </div>
        <div class="field">
          <label>Modelo</label>
          <input type="text" id="agModel" value="${esc(current.model || "combo1")}" placeholder="Ex: combo1, gpt-4o...">
        </div>
        <div class="field">
          <label>Modo de Resposta Padrão</label>
          <select id="agRespondMode">
            <option value="mention" ${current.respondMode !== "always" ? "selected" : ""}>Somente quando mencionado com @ (Padrão)</option>
            <option value="always" ${current.respondMode === "always" ? "selected" : ""}>Responder sempre</option>
          </select>
        </div>
      </div>

      <div class="field" style="margin-bottom:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
          <label style="margin:0;">Instruções / System Prompt do Agente</label>
          <button type="button" class="btn btn-sm btn-ghost" id="btnResetAgentPrompt" style="padding:3px 8px;font-size:11px;">↺ Restaurar Padrão STAGE//OS</button>
        </div>
        <textarea id="agInstructions" rows="10" style="font-family:var(--font-mono);font-size:12px;line-height:1.5;" placeholder="Defina a persona, capacidades e regras de atuação do agente...">${esc(current.instructions || "")}</textarea>
      </div>

      <div class="section-micro"><span>PARTICIPAÇÃO EM GRUPOS &amp; COMPORTAMENTO POR GRUPO</span></div>
      <p style="font-size:12px;color:var(--muted);margin:0 0 10px;">
        Escolha em quais chats/grupos este agente participa e se ele responde apenas quando chamado por <strong>@${esc(current.name)}</strong>, sempre ou silenciado.
      </p>
      <div style="display:flex;flex-direction:column;gap:7px;">
        ${groups.map(g => {
          const cfg = current.groups?.[g.id] || { enabled: true, mode: "inherit" };
          const enabled = cfg.enabled !== false;
          const mode = cfg.mode || "inherit";
          return `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:8px 10px;border:1px solid var(--border);border-radius:9px;background:rgba(255,255,255,0.02);">
              <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;font-weight:600;">
                <input type="checkbox" data-ag-grp-en="${esc(g.id)}" ${enabled ? "checked" : ""}>
                <span style="display:inline-flex;align-items:center;gap:6px;">${g.isGeneral ? svgIcon("globe", 13) : svgIcon("messages", 13)} ${esc(g.name)}</span>
              </label>
              <select data-ag-grp-mode="${esc(g.id)}" style="width:240px;font-size:12px;" ${!enabled ? "disabled" : ""}>
                <option value="inherit" ${mode === "inherit" ? "selected" : ""}>Seguir modo padrão do agente</option>
                <option value="mention" ${mode === "mention" ? "selected" : ""}>Somente quando mencionado (@)</option>
                <option value="always" ${mode === "always" ? "selected" : ""}>Responder sempre neste grupo</option>
                <option value="muted" ${mode === "muted" ? "selected" : ""}>Silenciado (apenas leitura)</option>
              </select>
            </div>
          `;
        }).join("")}
      </div>
    `;

    editorEl.querySelector("#btnActivateAgent")?.addEventListener("click", () => {
      settings.activeAiProfileId = current.id;
      syncActiveProfileToBotPolicy(settings);
      store.save(false, true);
      renderAgentsTab();
      ui.toast(`Agente "@${current.name}" selecionado como ativo!`);
    });

    editorEl.querySelector("#btnDuplicateAgent").onclick = () => {
      const copy = structuredClone(current);
      copy.id = "agent-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
      copy.name = `${current.name} Cópia`;
      settings.aiProfiles.push(copy);
      selectedAgentProfileId = copy.id;
      store.save(false, true);
      renderAgentsTab();
      ui.toast(`Perfil "${copy.name}" duplicado!`);
    };

    editorEl.querySelector("#btnDeleteAgent").onclick = () => {
      if (settings.aiProfiles.length <= 1) {
        return ui.toast("Mantenha pelo menos 1 perfil de agente configurado.");
      }
      ui.confirmModal("Excluir Perfil de Agente?", `Remover permanentemente o perfil "@${current.name}"?`, () => {
        settings.aiProfiles = settings.aiProfiles.filter(p => p.id !== current.id);
        if (settings.activeAiProfileId === current.id) {
          settings.activeAiProfileId = settings.aiProfiles[0].id;
          syncActiveProfileToBotPolicy(settings);
        }
        selectedAgentProfileId = settings.activeAiProfileId;
        store.save(false, true);
        renderAgentsTab();
        ui.toast("Perfil de agente excluído.");
      });
    };

    editorEl.querySelector("#agName").oninput = (e) => {
      current.name = e.target.value.trim() || "StageBot";
      if (isActive) syncActiveProfileToBotPolicy(settings);
      store.save(false, true);
      const pill = listEl.querySelector(`[data-agent-pick="${CSS.escape(current.id)}"] strong`);
      if (pill) pill.textContent = `@${current.name}`;
    };

    editorEl.querySelector("#agModel").oninput = (e) => {
      current.model = e.target.value.trim() || "combo1";
      if (isActive) syncActiveProfileToBotPolicy(settings);
      store.save(false, true);
    };

    editorEl.querySelector("#agRespondMode").onchange = (e) => {
      current.respondMode = e.target.value;
      if (isActive) syncActiveProfileToBotPolicy(settings);
      store.save(false, true);
      renderAgentsTab();
    };

    editorEl.querySelector("#agInstructions").oninput = (e) => {
      current.instructions = e.target.value;
      store.save(false, true);
    };

    editorEl.querySelector("#btnResetAgentPrompt").onclick = () => {
      ui.confirmModal("Restaurar Instruções Padrão?", "Substituir o System Prompt atual pelas instruções padrão completas do STAGE//OS?", () => {
        current.instructions = getDefaultAgentTemplate().instructions;
        store.save(false, true);
        renderAgentsTab();
        ui.toast("Instruções padrão restauradas!");
      });
    };

    editorEl.querySelectorAll("[data-ag-grp-en]").forEach(chk => {
      chk.onchange = () => {
        const gid = chk.dataset.agGrpEn;
        current.groups = current.groups || {};
        const prev = current.groups[gid] || { enabled: true, mode: "inherit" };
        current.groups[gid] = { ...prev, enabled: chk.checked };
        store.save(true, true);
        if (isActive) collab.broadcastBotInfo?.();
        renderAgentsTab();
      };
    });

    editorEl.querySelectorAll("[data-ag-grp-mode]").forEach(sel => {
      sel.onchange = () => {
        const gid = sel.dataset.agGrpMode;
        current.groups = current.groups || {};
        const prev = current.groups[gid] || { enabled: true, mode: "inherit" };
        current.groups[gid] = { ...prev, mode: sel.value };
        store.save(true, true);
        if (isActive) collab.broadcastBotInfo?.();
      };
    });
  }
  renderAgentsTab();

  // ==================== VERSIONS TAB LOGIC ====================
  async function fetchReleases(force = false) {
    const owner = (settings.githubOwner || "DyFuchs").trim();
    const repo = (settings.githubRepo || "stageOS").trim();
    if (versionsState.loading) return;
    if (!force && versionsState.fetchedOnce && versionsState.owner === owner && versionsState.repo === repo) {
      renderVersionsTab();
      return;
    }

    versionsState.loading = true;
    versionsState.error = null;
    versionsState.owner = owner;
    versionsState.repo = repo;
    renderVersionsTab();

    try {
      const response = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?per_page=20`,
        { headers: { Accept: "application/vnd.github.v3+json" } }
      );
      if (!response.ok) {
        throw new Error(response.status === 404
          ? `Repositório ou releases não encontrados em ${owner}/${repo} (404).`
          : `GitHub API: HTTP ${response.status}`);
      }
      const releases = await response.json();
      versionsState.releases = Array.isArray(releases) ? releases : [];
      versionsState.selectedVersion = versionsState.releases[0]?.tag_name || null;
      versionsState.fetchedOnce = true;
      settings.cachedReleases = versionsState.releases.slice(0, 10).map(r => ({
        tag_name: r.tag_name,
        published_at: r.published_at,
        prerelease: r.prerelease,
        draft: r.draft,
        body: r.body,
        assets: (r.assets || []).map(a => ({ name: a.name, size: a.size, browser_download_url: a.browser_download_url }))
      }));
      store.save(false, true);
    } catch (err) {
      versionsState.error = err.message;
      const cached = settings.cachedReleases;
      if (Array.isArray(cached) && cached.length) {
        versionsState.releases = cached;
        versionsState.selectedVersion = cached[0]?.tag_name || null;
      }
    } finally {
      versionsState.loading = false;
      renderVersionsTab();
    }
  }

  function renderVersionsTab() {
    const versionTab = root.querySelector("#versions-tab-content");
    if (!versionTab) return;

    const { releases, loading, error, selectedVersion } = versionsState;
    const selectedRelease = releases.find(r => r.tag_name === selectedVersion) || releases[0];
    const owner = settings.githubOwner || "DyFuchs";
    const repo = settings.githubRepo || "stageOS";

    const releasesHtml = releases.map(r => `
      <button type="button" class="version-item ${r.tag_name === selectedRelease?.tag_name ? "active" : ""}" data-version="${esc(r.tag_name)}" ${loading ? "disabled" : ""}>
        <span class="version-tag">${esc(r.tag_name)}</span>
        <span class="version-date">${r.published_at ? new Date(r.published_at).toLocaleDateString("pt-BR") : "—"}</span>
      </button>
    `).join("");

    let contentHtml = "";
    if (loading && releases.length === 0) {
      contentHtml = `<div class="versions-loading">Consultando releases de ${esc(owner)}/${esc(repo)}...</div>`;
    } else if (error && releases.length === 0) {
      contentHtml = `
        <div class="versions-error">
          <div>${esc(error)}</div>
          <button type="button" class="btn btn-sm" id="btnRetryReleases" style="margin-top:10px;">↻ Tentar novamente</button>
        </div>
      `;
    } else if (releases.length === 0) {
      contentHtml = `<div class="versions-empty">Nenhum release publicado ainda em <strong>${esc(owner)}/${esc(repo)}</strong>.</div>`;
    } else if (selectedRelease) {
      const assets = selectedRelease.assets || [];
      const assetHtml = assets.map(a => `
        <button type="button" class="version-asset-btn" data-url="${esc(a.browser_download_url)}" data-filename="${esc(a.name)}">
          <span class="asset-name">${esc(a.name)}</span>
          <span class="asset-size">(${Math.max(0.1, Math.round((a.size || 0) / 1024 / 1024 * 10) / 10)} MB)</span>
          <span class="asset-download">↓ Baixar</span>
        </button>
      `).join("");

      contentHtml = `
        <div class="version-detail">
          <div class="version-header">
            <h4>${esc(selectedRelease.tag_name)}</h4>
            <span class="version-meta">
              ${selectedRelease.published_at ? `Publicado em ${new Date(selectedRelease.published_at).toLocaleDateString("pt-BR")}` : ""}
              ${selectedRelease.prerelease ? `<span class="chip chip-warn" style="margin-left:6px;">Pré-release</span>` : ""}
              ${selectedRelease.draft ? `<span class="chip" style="margin-left:6px;">Rascunho</span>` : ""}
            </span>
          </div>
          <div class="version-body">${renderSafeMarkdown(selectedRelease.body || "Sem notas de release.")}</div>
          ${assetHtml ? `<div class="version-assets">${assetHtml}</div>` : `<p style="color:var(--muted);font-size:12px;">Nenhum instalador anexado a este release.</p>`}
        </div>
      `;
    }

    versionTab.innerHTML = `
      <div class="versions-split">
        <div class="versions-list">
          <div class="versions-list-header">
            <strong>${esc(owner)}/${esc(repo)}</strong>
            <button type="button" class="btn btn-sm btn-ghost" id="btnRefreshReleases" ${loading ? "disabled" : ""}>↻ Atualizar</button>
          </div>
          <div class="versions-list-body">
            ${releasesHtml || (loading ? `<div class="versions-loading">Carregando...</div>` : `<div class="versions-empty">Sem releases</div>`)}
          </div>
        </div>
        <div class="versions-detail" id="versions-detail-panel">
          ${contentHtml}
        </div>
      </div>
    `;

    versionTab.querySelectorAll(".version-item").forEach(btn => {
      btn.onclick = () => {
        versionsState.selectedVersion = btn.dataset.version;
        renderVersionsTab();
      };
    });
    versionTab.querySelector("#btnRefreshReleases")?.addEventListener("click", () => fetchReleases(true));
    versionTab.querySelector("#btnRetryReleases")?.addEventListener("click", () => fetchReleases(true));
    versionTab.querySelectorAll(".version-asset-btn").forEach(btn => {
      btn.onclick = () => downloadAsset(btn.dataset.url, btn.dataset.filename);
    });
  }

  async function downloadAsset(url, filename) {
    if (!window.electronAPI?.downloadAsset) {
      window.open(url, "_blank", "noopener");
      return;
    }

    let cancelled = false;
    let lastReceived = 0;
    let lastTime = Date.now();
    let unsubscribe = null;

    ui.openModal(`Baixando ${filename}`, `
      <div class="download-progress-modal-content">
        <div class="download-progress-version">${esc(filename)}</div>
        <div class="download-progress-bar-wrap">
          <div class="download-progress-bar" id="assetDownloadBar" style="width:0%"></div>
        </div>
        <div class="download-progress-stats">
          <span id="assetDownloadReceived">0 MB</span>
          <span id="assetDownloadPercent">0%</span>
          <span id="assetDownloadSpeed">—</span>
        </div>
        <div style="display:flex;justify-content:flex-end;margin-top:12px;">
          <button type="button" class="btn btn-ghost btn-sm" id="assetDownloadCancel">Cancelar Download</button>
        </div>
      </div>
    `, (body) => {
      const bar = body.querySelector("#assetDownloadBar");
      const receivedEl = body.querySelector("#assetDownloadReceived");
      const percentEl = body.querySelector("#assetDownloadPercent");
      const speedEl = body.querySelector("#assetDownloadSpeed");

      const cleanup = () => {
        if (typeof unsubscribe === "function") {
          unsubscribe();
          unsubscribe = null;
        }
      };

      body.querySelector("#assetDownloadCancel").onclick = async () => {
        cancelled = true;
        cleanup();
        try { await window.electronAPI.cancelAssetDownload?.(); } catch (_) {}
        ui.closeModal();
        ui.toast("Download cancelado.");
      };

      unsubscribe = window.electronAPI.onAssetDownloadProgress((progress) => {
        if (cancelled || !progress) return;
        const { state, received = 0, total = 0, percent = 0, error } = progress;

        if (state === "downloading") {
          const now = Date.now();
          const dt = (now - lastTime) / 1000;
          if (dt > 0.15) {
            const speed = Math.max(0, (received - lastReceived) / dt / 1024 / 1024);
            speedEl.textContent = `${speed.toFixed(1)} MB/s`;
            lastReceived = received;
            lastTime = now;
          }
          if (total > 0 && percent >= 0) {
            bar.style.width = `${percent}%`;
            percentEl.textContent = `${percent}%`;
            receivedEl.textContent = `${(received / 1024 / 1024).toFixed(1)} MB / ${(total / 1024 / 1024).toFixed(1)} MB`;
          } else {
            receivedEl.textContent = `${(received / 1024 / 1024).toFixed(1)} MB`;
            percentEl.textContent = "—";
          }
        } else if (state === "completed") {
          cleanup();
          ui.closeModal();
          showRestartDialog(filename);
        } else if (state === "canceled") {
          cleanup();
          ui.closeModal();
        } else if (state === "error") {
          cleanup();
          ui.closeModal();
          ui.toast(`Erro no download: ${error || "falha desconhecida"}`);
        }
      });

      window.electronAPI.downloadAsset(url, filename).then((res) => {
        if (res && !res.ok && !res.canceled && !cancelled) {
          cleanup();
          ui.closeModal();
          ui.toast(res.message || "Não foi possível baixar o arquivo.");
        }
      }).catch((err) => {
        if (!cancelled) {
          cleanup();
          ui.closeModal();
          ui.toast(`Erro: ${err.message}`);
        }
      });
    });
  }

  function showRestartDialog(filename) {
    ui.openModal("Download Concluído", `
      <p style="margin:0 0 8px;color:var(--text);">O arquivo <strong>${esc(filename)}</strong> foi baixado com sucesso.</p>
      <p style="margin:0 0 14px;color:var(--muted);font-size:12.5px;">Você pode reiniciar o aplicativo agora ou aplicar depois.</p>
      <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
        <button type="button" class="btn btn-ghost" id="rsCancel">Cancelar</button>
        <button type="button" class="btn" id="rsLater">Atualizar ao reiniciar</button>
        <button type="button" class="btn btn-neon" id="rsNow">${svgIcon("zap", 13)} Reiniciar e atualizar</button>
      </div>
    `, (body) => {
      body.querySelector("#rsCancel").onclick = () => ui.closeModal();
      body.querySelector("#rsLater").onclick = async () => {
        await window.electronAPI?.setInstallOnQuit?.(true);
        ui.closeModal();
        ui.toast("Aplicação agendada para o próximo reinício.");
      };
      body.querySelector("#rsNow").onclick = async () => {
        ui.closeModal();
        await window.electronAPI?.restartApp?.();
      };
    });
  }

  if (activeSettingsTab === "versoes") {
    fetchReleases(false);
  }

  // ==================== TAB SWITCHING ====================
  function switchTab(tab) {
    setSettingsActiveTab(tab);
    root.querySelectorAll(".settings-tab-btn").forEach(b => {
      const act = b.dataset.tab === tab;
      b.classList.toggle("active", act);
      b.setAttribute("aria-selected", String(act));
    });
    root.querySelectorAll(".settings-tab-panel").forEach(p => {
      const act = p.dataset.tabPanel === tab;
      p.classList.toggle("active", act);
      p.hidden = !act;
    });
    if (tab === "versoes") fetchReleases(false);
    if (tab === "agentes") renderAgentsTab();
  }

  root.querySelectorAll(".settings-tab-btn").forEach(btn => {
    btn.onclick = () => switchTab(btn.dataset.tab);
  });

  // ==================== PROFILE HANDLERS ====================
  const refreshAvatarPreview = () => {
    const prev = root.querySelector("#setAvatarPreview");
    if (prev) prev.innerHTML = renderAvatarPreviewHtml(store.session.name, store.session.color, user.avatar, 60);
  };

  root.querySelector("#setUserName").oninput = (e) => {
    const prevName = store.session.name;
    store.session.name = e.target.value;
    if (!store.session.isTestPeer) user.name = e.target.value;
    syncUserProfileToTeam(prevName);
    refreshAvatarPreview();
    store.save(true, true);
  };
  root.querySelector("#setUserColor").onchange = (e) => {
    store.session.color = e.target.value;
    if (!store.session.isTestPeer) user.color = e.target.value;
    syncUserProfileToTeam();
    refreshAvatarPreview();
    store.save(true);
  };
  root.querySelector("#setUserAvatar").oninput = (e) => {
    user.avatar = e.target.value.trim();
    syncUserProfileToTeam();
    refreshAvatarPreview();
    store.save(true, true);
  };
  root.querySelector("#setUserAvatarFile").onchange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 250 * 1024) {
      return ui.toast("Escolha uma imagem de até 250 KB ou informe uma URL.");
    }
    const reader = new FileReader();
    reader.onload = () => {
      user.avatar = String(reader.result || "");
      syncUserProfileToTeam();
      store.save(true);
      ui.toast("Foto de perfil atualizada!");
    };
    reader.readAsDataURL(file);
  };
  root.querySelector("#btnClearAvatar")?.addEventListener("click", () => {
    user.avatar = "";
    syncUserProfileToTeam();
    store.save(true);
    ui.toast("Foto removida (usando iniciais).");
  });

  root.querySelector("#setUserBio").oninput = (e) => {
    user.bio = e.target.value;
    syncUserProfileToTeam();
    store.save(true, true);
  };
  root.querySelector("#setUserEmail").oninput = (e) => {
    user.email = e.target.value.trim();
    syncUserProfileToTeam();
    store.save(true, true);
  };
  root.querySelector("#setUserPhone").oninput = (e) => {
    user.contacts.phone = e.target.value;
    syncUserProfileToTeam();
    store.save(true, true);
  };
  root.querySelector("#setUserWhatsapp").oninput = (e) => {
    user.contacts.whatsapp = e.target.value;
    syncUserProfileToTeam();
    store.save(true, true);
  };
  root.querySelector("#setUserWebsite").oninput = (e) => {
    user.contacts.website = e.target.value.trim();
    syncUserProfileToTeam();
    store.save(true, true);
  };
  root.querySelector("#setUserPix").oninput = (e) => {
    user.pixKey = e.target.value.trim();
    syncUserProfileToTeam();
    store.save(true, true);
  };
  root.querySelector("#setUserGithub").oninput = (e) => {
    user.github = e.target.value.trim();
    syncUserProfileToTeam();
    store.save(true, true);
  };
  root.querySelector("#btnAddSocialLink").onclick = () => {
    user.socials.push({ type: "instagram", label: "Instagram", url: "" });
    syncUserProfileToTeam();
    store.save(true, true);
    renderSocialsList();
  };

  // ==================== HOST & GERAL HANDLERS ====================
  const btnCopyTok = root.querySelector("#btnCopyPartToken");
  if (btnCopyTok) {
    btnCopyTok.onclick = async () => {
      try {
        await navigator.clipboard.writeText(appInfo.participantToken || "");
        ui.toast("Token de Participante copiado!");
      } catch (_) {
        ui.toast("Copie o token manualmente.");
      }
    };
  }

  root.querySelectorAll("[data-preset-pick]").forEach(btn => {
    btn.onclick = () => {
      settings.colorPreset = btn.dataset.presetPick;
      ui.applySettings();
      store.save(false);
    };
  });

  const btnToggleHost = root.querySelector("#btnToggleHost");
  btnToggleHost.onclick = async () => {
    if (!window.electronAPI?.startCollabHost) return ui.toast("Disponível no app Desktop Electron.");
    if (appInfo.serverRunning) {
      btnToggleHost.disabled = true;
      try {
        await window.electronAPI.stopCollabHost();
        collab.disconnect();
        appInfo.serverRunning = false;
        appInfo.hostToken = "";
        appInfo.participantToken = "";
        ui.toast("Host encerrado.");
        store.save(false);
      } finally {
        btnToggleHost.disabled = false;
      }
      return;
    }

    const room = root.querySelector("#setRoom").value.trim() || "sala-producao";
    const password = root.querySelector("#setPass").value;
    store.session.name = root.querySelector("#setUserName").value.trim() || "Host";
    store.session.color = root.querySelector("#setUserColor").value;
    if (!store.session.isTestPeer) {
      user.name = store.session.name;
      user.color = store.session.color;
    }
    syncUserProfileToTeam();
    settings.collabRoom = room;
    settings.collabPassword = password;

    btnToggleHost.disabled = true;
    btnToggleHost.textContent = "Iniciando Host...";

    try {
      const res = await window.electronAPI.startCollabHost({
        port: 8787,
        room,
        password,
        initialState: { projects: store.state.projects, activeProjectId: store.state.activeProjectId }
      });
      if (!res?.ok) {
        ui.toast(res?.message || "Erro ao abrir servidor na porta 8787.");
        return;
      }

      const activeRoom = res.room || room;
      const activePort = res.port || 8787;
      const hostToken = String(res.hostToken || "").trim();

      appInfo.serverRunning = true;
      appInfo.serverPort = activePort;
      appInfo.hostRoom = activeRoom;
      appInfo.hasPassword = Boolean(res.hasPassword);
      appInfo.localIPs = res.ips || [];
      appInfo.hostToken = hostToken;
      appInfo.participantToken = res.participantToken || "";

      const joinRes = await collab.connectToRoom({
        url: `ws://localhost:${activePort}`,
        room: activeRoom,
        password,
        token: hostToken,
        isHost: true
      });
      if (joinRes?.ok) {
        ui.playRoomEntryAnimation({
          room: activeRoom,
          userName: store.session.name,
          projectCount: store.state.projects.length,
          isHost: true
        });
        ui.toast(`Sala "${activeRoom}" hospedada e conectada!`);
      } else {
        ui.toast(joinRes?.reason || "Host aberto, mas falha ao conectar localmente.");
      }
      store.save(false);
    } catch (err) {
      ui.toast(`Erro ao hospedar sala: ${err?.message || err}`);
    } finally {
      btnToggleHost.disabled = false;
      btnToggleHost.textContent = appInfo.serverRunning ? "⏹ Parar Host" : "▶ Hospedar Sala (Este PC)";
    }
  };

  root.querySelector("#btnOpenJoinModal").onclick = () => ui.openJoinRoomModal();
  root.querySelector("#btnOpenSecondWin").onclick = () => {
    if (window.electronAPI?.openNewWindow) window.electronAPI.openNewWindow(true);
    else window.open(window.location.href + "?peer=2&clean=1", "_blank");
  };

  // ==================== EXTERNAL ACCESS (CLOUDFLARED MOBILE) ====================
  const syncExternalAccessView = (nextState) => {
    if (nextState && typeof nextState === "object") {
      externalAccessState = { ...externalAccessState, ...nextState };
    }
    const badge = root.querySelector("#extStatusBadge");
    const toggleBtn = root.querySelector("#btnToggleExternalAccess");
    const detailsEl = root.querySelector("#extAccessDetails");
    if (!badge || !toggleBtn || !detailsEl) return;

    const isOn = Boolean(externalAccessState.running);
    badge.className = `chip ${isOn ? "chip-cyan" : ""}`;
    badge.innerHTML = `<span style="width:7px;height:7px;border-radius:50%;background:${isOn ? "#22c55e" : "#64748b"};display:inline-block;"></span> ${isOn ? "Online" : "Offline"}`;

    toggleBtn.className = `btn ${isOn ? "btn-danger" : "btn-neon"} btn-sm`;
    toggleBtn.innerHTML = isOn
      ? `${svgIcon("stop", 13)} Desligar Acesso Externo`
      : `${svgIcon("play", 13)} Ligar Acesso Externo`;

    if (!isOn) {
      detailsEl.innerHTML = `
        <div style="font-size:12px;color:var(--muted);padding:8px 10px;border:1px dashed var(--border);border-radius:8px;">
          Acesso externo desligado. Clique em <strong>Ligar Acesso Externo</strong> para gerar um link seguro com token para seu celular.
        </div>
      `;
      return;
    }

    const pubUrl = externalAccessState.publicLink || externalAccessState.publicUrl || "";
    const lanUrl = externalAccessState.lanLink || externalAccessState.localLink || "";
    const notice = externalAccessState.cloudflaredNotice || "Túnel público Cloudflared indisponível. Para habilitar HTTPS público fora da sua rede, instale via: winget install Cloudflare.cloudflared";

    detailsEl.innerHTML = `
      <div class="info-banner" style="display:flex;flex-direction:column;gap:8px;">
        ${pubUrl ? `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div style="min-width:0;flex:1;">
              <strong>URL Pública (Cloudflared):</strong><br>
              <span class="mono" id="lblExtPublicLink" style="font-size:11.5px;word-break:break-all;color:var(--neon-cyan);">${esc(pubUrl)}</span>
            </div>
            <button type="button" class="btn btn-sm btn-neon" id="btnCopyExternalPublicLink">${svgIcon("copy", 12)} Copiar Link</button>
          </div>
        ` : `
          <div style="font-size:12px;color:var(--warn);">${esc(notice)}</div>
        `}
        ${lanUrl ? `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-top:6px;border-top:1px solid var(--border);">
            <div style="min-width:0;flex:1;">
              <strong>URL Rede Local (Wi-Fi / LAN):</strong><br>
              <span class="mono" id="lblExtLanLink" style="font-size:11.5px;word-break:break-all;">${esc(lanUrl)}</span>
            </div>
            <button type="button" class="btn btn-sm" id="btnCopyExternalLanLink">${svgIcon("copy", 12)} Copiar Link</button>
          </div>
        ` : ""}
        <div style="font-size:11px;color:var(--muted);">
          Porta: <span class="mono">${esc(externalAccessState.port || 4790)}</span> • Token ativo • Clientes conectados: <strong id="lblExtClients">${Number(externalAccessState.clientsCount || 0)}</strong>
        </div>
      </div>
    `;

    detailsEl.querySelector("#btnCopyExternalPublicLink")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(pubUrl);
        ui.toast("Link público Cloudflared copiado!");
      } catch (_) {
        ui.toast("Não foi possível copiar automaticamente.");
      }
    });
    detailsEl.querySelector("#btnCopyExternalLanLink")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(lanUrl);
        ui.toast("Link da rede local (LAN) copiado!");
      } catch (_) {
        ui.toast("Não foi possível copiar automaticamente.");
      }
    });
  };

  const refreshExternalAccessStatus = async () => {
    if (!window.electronAPI?.getExternalAccessStatus) return;
    try {
      const st = await window.electronAPI.getExternalAccessStatus();
      if (st && typeof st === "object") syncExternalAccessView(st);
    } catch (_) {}
  };
  refreshExternalAccessStatus();

  root.querySelector("#btnRefreshExternalStatus")?.addEventListener("click", async () => {
    await refreshExternalAccessStatus();
    ui.toast("Status do Acesso Externo atualizado.");
  });

  const btnToggleExtAccess = root.querySelector("#btnToggleExternalAccess");
  if (btnToggleExtAccess) {
    btnToggleExtAccess.onclick = async () => {
      if (!window.electronAPI?.startExternalAccess) {
        return ui.toast("Disponível apenas no app Desktop Electron.");
      }
      if (externalAccessState.running) {
        btnToggleExtAccess.disabled = true;
        try {
          await window.electronAPI.stopExternalAccess?.();
          syncExternalAccessView({ running: false, publicUrl: "", publicLink: "", lanLink: "", localLink: "", clientsCount: 0 });
          ui.toast("Acesso Externo desligado.");
        } catch (err) {
          ui.toast(`Erro ao desligar Acesso Externo: ${err?.message || err}`);
        } finally {
          btnToggleExtAccess.disabled = false;
        }
        return;
      }

      const room = root.querySelector("#setRoom")?.value.trim() || settings.collabRoom || "sala-producao";
      btnToggleExtAccess.disabled = true;
      btnToggleExtAccess.textContent = "Iniciando Acesso Externo...";
      try {
        const res = await window.electronAPI.startExternalAccess({
          room,
          mode: "external",
          separatePassword: Boolean(settings.separateRoomPassword),
          initialState: { projects: store.state.projects, activeProjectId: store.state.activeProjectId }
        });
        if (!res?.ok) {
          ui.toast(res?.message || res?.error || "Erro ao iniciar servidor de Acesso Externo.");
          return;
        }
        syncExternalAccessView(res);
        // Ao ligar o acesso externo o servidor pode ser religado em LAN: token novo?
        if (!collab.connectedWs || (res.hostToken && collab.roomToken !== res.hostToken)) {
          const joinRes = await collab.connectToRoom({
            url: `ws://127.0.0.1:${res.port || 8787}/ws`,
            room: res.room || room,
            password: settings.collabPassword || "",
            token: res.hostToken || "",
            isHost: true
          });
          ui.toast(joinRes?.ok
            ? "Sala hospedada e acesso externo online!"
            : "Servidor ativo, mas não foi possível entrar como Host.");
        } else {
          ui.toast(res.publicLink
            ? "Acesso Externo online com túnel Cloudflared!"
            : "Acesso Externo online na rede local (LAN)!");
        }
        setTimeout(refreshExternalAccessStatus, 2500);
      } catch (err) {
        ui.toast(`Erro ao iniciar Acesso Externo: ${err?.message || err}`);
      } finally {
        btnToggleExtAccess.disabled = false;
        syncExternalAccessView(externalAccessState);
      }
    };
  }

  root.querySelector("#btnCopyHostLink")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(hostJoinLink);
      ui.toast("Link completo copiado! Envie para a equipe.");
    } catch (_) {
      ui.toast("Não foi possível copiar o link.");
    }
  });
  root.querySelector("#btnShowHostTokens")?.addEventListener("click", () => {
    const box = root.querySelector("#hostTokensBox");
    if (box) box.style.display = box.style.display === "none" ? "block" : "none";
  });
  root.querySelector("#setSeparatePassword")?.addEventListener("change", (e) => {
    settings.separateRoomPassword = e.target.checked;
    store.save(false, true);
    ui.toast(e.target.checked
      ? "Senha separada: o link não inclui a senha da sala."
      : "Senha incluída no link completo.");
    renderSettings(root, ui, appInfo, updaterState);
  });

  const renderExtUsers = async () => {
    const host = root.querySelector("#extUsersList");
    if (!host) return;
    if (!window.electronAPI?.authListUsers) {
      host.innerHTML = '<div style="font-size:11.5px;color:var(--muted);">Contas de acesso disponíveis apenas no app Desktop.</div>';
      return;
    }
    const res = await window.electronAPI.authListUsers();
    const users = res?.users || [];
    host.innerHTML = users.length
      ? users.map(u => `
          <div style="display:flex;align-items:center;gap:8px;padding:5px 8px;border:1px solid var(--border);border-radius:7px;font-size:12px;">
            ${svgIcon("user", 12)}
            <span style="flex:1;">${esc(u.username)}</span>
            <span class="mono" style="font-size:10px;color:var(--muted);">${u.lastLoginAt ? "já entrou" : "nunca entrou"}</span>
            <button type="button" class="icon-btn" data-ext-del-user="${esc(u.id)}" style="width:22px;height:22px;">${svgIcon("trash", 10)}</button>
          </div>
        `).join("")
      : '<div style="font-size:11.5px;color:var(--muted);">Nenhuma conta criada. O link de convite continua funcionando.</div>';
    host.querySelectorAll("[data-ext-del-user]").forEach(btn => {
      btn.onclick = async () => {
        const r = await window.electronAPI.authDeleteUser(btn.dataset.extDelUser);
        if (r?.ok) { ui.toast("Conta removida."); renderExtUsers(); }
        else ui.toast(r?.reason || "Falha ao remover conta.");
      };
    });
  };
  renderExtUsers();

  const renderDriveStatus = async () => {
    const box = root.querySelector("#driveStatusText");
    if (!box) return;
    if (!window.electronAPI?.driveStatus) {
      box.textContent = "Drive disponível apenas no app Desktop.";
      return;
    }
    const st = await window.electronAPI.driveStatus();
    box.innerHTML = st.connected
      ? '<span style="color:#22c55e;">● Conectado</span> • backup manual/automático por arquivo'
      : (st.configured
        ? '<span style="color:#f59e0b;">● Credenciais salvas, conta não conectada</span>'
        : '<span style="color:var(--muted);">○ Não configurado</span>');
  };
  renderDriveStatus();
  root.querySelector("#btnDriveSaveConfig")?.addEventListener("click", async () => {
    if (!window.electronAPI?.driveSetConfig) return ui.toast("Disponível apenas no app Desktop.");
    const clientId = root.querySelector("#driveClientId")?.value.trim() || "";
    const clientSecret = root.querySelector("#driveClientSecret")?.value || "";
    if (!clientId) return ui.toast("Informe o Client ID do Google.");
    await window.electronAPI.driveSetConfig(clientId, clientSecret);
    ui.toast("Credenciais do Drive salvas no app Desktop.");
    renderDriveStatus();
  });
  root.querySelector("#btnDriveConnect")?.addEventListener("click", async () => {
    if (!window.electronAPI?.driveConnect) return ui.toast("Disponível apenas no app Desktop.");
    ui.toast("Abrindo autorização do Google no navegador…");
    const res = await window.electronAPI.driveConnect();
    if (res?.ok) { ui.toast("Google Drive conectado!"); renderDriveStatus(); }
    else ui.toast(res?.reason || "Não foi possível conectar o Drive.");
  });

  root.querySelector("#btnExtCreateUser")?.addEventListener("click", async () => {
    const username = root.querySelector("#extNewUser")?.value.trim() || "";
    const password = root.querySelector("#extNewPass")?.value || "";
    if (!window.electronAPI?.authCreateUser) return ui.toast("Disponível apenas no app Desktop.");
    const res = await window.electronAPI.authCreateUser(username, password);
    if (!res?.ok) return ui.toast(res?.reason || "Não foi possível criar a conta.");
    root.querySelector("#extNewUser").value = "";
    root.querySelector("#extNewPass").value = "";
    ui.toast(`Conta "${username}" criada para acesso no navegador.`);
    renderExtUsers();
  });

  root.querySelector("#setTheme").onchange = (e) => { settings.theme = e.target.value; ui.applySettings(); store.save(false); };
  root.querySelector("#setScreenMode").onchange = (e) => { settings.screenMode = e.target.value; store.save(false, true); window.electronAPI?.setWindowMode?.(settings.screenMode); };
  root.querySelector("#setDensity")?.addEventListener("change", (e) => {
    settings.density = e.target.value;
    if (settings.density === "default") delete document.documentElement.dataset.density;
    else document.documentElement.dataset.density = settings.density;
    store.save(false, true);
    ui.toast(`Densidade da interface: ${settings.density}.`);
  });
  if (settings.density && settings.density !== "default") {
    document.documentElement.dataset.density = settings.density;
  }
  root.querySelector("#setFontSize").oninput = (e) => {
    settings.fontSize = Number(e.target.value);
    root.querySelector("#lblFontVal").textContent = `${settings.fontSize}px`;
    ui.applySettings();
    store.save(false, true);
  };
  root.querySelector("#setZoom").oninput = (e) => {
    settings.zoom = Number(e.target.value);
    root.querySelector("#lblZoomVal").textContent = `${Math.round(settings.zoom * 100)}%`;
    ui.applySettings();
    store.save(false, true);
  };

  root.querySelector("#setOrbCollabHub").onchange = (e) => {
    settings.floatingOrbs.collabHub = e.target.checked;
    settings.floatingOrbs.taskDock = e.target.checked;
    store.save(false, true);
    collab.renderHub();
    ui.toast(e.target.checked ? "Bolinha Acesso Rápido ativada." : "Bolinha Acesso Rápido ocultada.");
  };

  // ==================== SHOTGUN INTEGRATION HANDLERS ====================
  const sgKeyInp = root.querySelector("#setShotgunKey");
  const sgOrgInp = root.querySelector("#setShotgunOrg");
  const sgToggleBtn = root.querySelector("#btnToggleShotgunKey");
  const sgSyncBtn = root.querySelector("#btnTestSyncShotgun");
  const sgStatus = root.querySelector("#shotgunStatusMsg");
  const sgEventsBox = root.querySelector("#shotgunEventsList");

  if (sgKeyInp) {
    sgKeyInp.oninput = (e) => {
      settings.shotgunApiKey = e.target.value.trim();
      store.save(false, true);
    };
  }
  if (sgOrgInp) {
    sgOrgInp.oninput = (e) => {
      settings.shotgunOrganizerId = e.target.value.trim();
      store.save(false, true);
    };
  }
  if (sgToggleBtn && sgKeyInp) {
    sgToggleBtn.onclick = () => {
      sgKeyInp.type = sgKeyInp.type === "password" ? "text" : "password";
    };
  }
  if (sgSyncBtn) {
    sgSyncBtn.onclick = async () => {
      const apiKey = (settings.shotgunApiKey || "").trim();
      const orgId = (settings.shotgunOrganizerId || "").trim();
      if (!apiKey) {
        return ui.toast("Informe a Shotgun API Key.");
      }
      sgSyncBtn.disabled = true;
      if (sgStatus) sgStatus.textContent = "Consultando eventos na Shotgun...";
      try {
        const res = await fetchShotgunEvents(apiKey, orgId);
        const events = Array.isArray(res?.events) ? res.events : (Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []));
        if (!res?.ok && !events.length) {
          if (sgStatus) sgStatus.textContent = res?.error || "Falha ao consultar Shotgun API.";
          ui.toast(res?.error || "Erro ao conectar à Shotgun.");
          return;
        }
        if (sgStatus) sgStatus.textContent = `Conexão OK! ${events.length} evento(s) encontrado(s).`;
        if (sgEventsBox) {
          sgEventsBox.innerHTML = events.length ? events.slice(0, 10).map(ev => {
            const eid = ev.id || ev.eventId || "";
            const ename = ev.name || ev.title || `Evento #${eid}`;
            const edate = ev.startTime || ev.start_time || ev.date || "";
            return `
              <div class="hub-row" style="padding:7px 10px;">
                <div style="min-width:0;flex:1;">
                  <strong style="font-size:12.5px;">${esc(ename)}</strong>
                  <div class="mono" style="font-size:10.5px;color:var(--muted);">ID: ${esc(eid)} ${edate ? `• ${esc(String(edate).slice(0, 10))}` : ""}</div>
                </div>
                <button type="button" class="btn btn-sm btn-neon" data-sg-sync-ev="${esc(eid)}">${svgIcon("download", 12)} Sincronizar p/ Projeto</button>
              </div>
            `;
          }).join("") : `<div style="font-size:12px;color:var(--muted);">Nenhum evento listado para o Organizer ID ${esc(orgId)}.</div>`;

          sgEventsBox.querySelectorAll("[data-sg-sync-ev]").forEach(btn => {
            btn.onclick = async () => {
              const proj = store.getActiveProject();
              if (!proj) return ui.toast("Selecione ou crie um projeto antes de sincronizar.");
              btn.disabled = true;
              btn.textContent = "Sincronizando...";
              try {
                const syncRes = await syncShotgunToProject(proj, apiKey, orgId, btn.dataset.sgSyncEv);
                if (!syncRes?.ok) {
                  ui.toast(syncRes?.error || "Erro ao sincronizar evento Shotgun.");
                  return;
                }
                store.save(true);
                const sm = syncRes.summary || {};
                const lotsCount = (sm.lotsAdded || 0) + (sm.lotsUpdated || 0);
                const promCount = (sm.promotersAdded || 0) + (sm.promotersUpdated || 0);
                ui.toast(`Shotgun sincronizado: ${lotsCount} lote(s), ${promCount} promoter(s), +${sm.salesAdded || 0} vendas!`);
              } catch (err) {
                ui.toast(`Erro ao sincronizar: ${err.message}`);
              } finally {
                btn.disabled = false;
                btn.innerHTML = `${svgIcon("download", 12)} Sincronizar p/ Projeto`;
              }
            };
          });
        }
      } catch (err) {
        if (sgStatus) sgStatus.textContent = `Erro: ${err.message}`;
        ui.toast(`Erro Shotgun: ${err.message}`);
      } finally {
        sgSyncBtn.disabled = false;
      }
    };
  }

  // Layout Profiles
  root.querySelector("#setProfSelect").onchange = (e) => { store.state.activeProfileId = e.target.value; store.save(false); };
  root.querySelector("#btnNewProfile").onclick = () => {
    ui.promptModal("Novo Perfil de Módulos", "Nome do perfil", "Ex: Equipe Técnica / Backstage", (name) => {
      const id = "prof-" + Date.now().toString(36);
      layoutProfiles.push({ id, name, modules: [...activeProf.modules] });
      store.state.activeProfileId = id;
      store.save(false);
      ui.toast("Perfil criado!");
    });
  };
  root.querySelectorAll("[data-pmod]").forEach(chk => {
    chk.onchange = () => {
      const mid = chk.dataset.pmod;
      if (chk.checked && !activeProf.modules.includes(mid)) activeProf.modules.push(mid);
      else if (!chk.checked) activeProf.modules = activeProf.modules.filter(x => x !== mid);
      store.save(false);
    };
  });

  // ==================== AI AGENTS CONNECTION & CREATE HANDLERS ====================
  root.querySelector("#setAiEndpoint").oninput = (e) => {
    settings.aiEndpoint = e.target.value.trim();
    store.save(false, true);
  };
  root.querySelector("#setAiApiKey").oninput = (e) => {
    settings.aiApiKey = e.target.value.trim();
    store.save(false, true);
  };
  root.querySelector("#setAiShowReasoning").onchange = (e) => {
    settings.aiShowReasoning = e.target.checked;
    store.save(false, true);
  };
  root.querySelector("#btnNewAgentProfile").onclick = () => {
    ui.promptModal("Novo Perfil de Agente de IA", "Nome do Agente (usado para @menção)", "Ex: ProdutorBot", (name) => {
      const tpl = getDefaultAgentTemplate();
      const newProf = {
        ...tpl,
        id: "agent-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 4),
        name: name.trim(),
        groups: {}
      };
      settings.aiProfiles.push(newProf);
      selectedAgentProfileId = newProf.id;
      store.save(false, true);
      renderAgentsTab();
      ui.toast(`Agente "@${newProf.name}" criado!`);
    });
  };

  // ==================== AUTO-BACKUP, REMINDERS & SYSTEM SHORTCUT HANDLERS ====================
  root.querySelector("#btnOpenShortcutsFromSettings")?.addEventListener("click", () => {
    if (typeof ui.openShortcutsModal === "function") ui.openShortcutsModal();
    else ui.toast("Pressione '?' para ver os atalhos de teclado.");
  });
  root.querySelector("#btnOpenTrashFromSettings")?.addEventListener("click", () => {
    if (typeof ui.openTrashModal === "function") ui.openTrashModal();
    else ui.toast("Lixeira indisponível neste contexto.");
  });

  root.querySelector("#setRemindersEnabled")?.addEventListener("change", (e) => {
    settings.reminders.enabled = e.target.checked;
    store.save(false, true);
    ui.toast(e.target.checked ? "Lembretes nativos ativados." : "Lembretes nativos desativados.");
  });
  root.querySelector("#setSoundEnabled")?.addEventListener("change", (e) => {
    settings.soundEnabled = e.target.checked;
    store.save(false, true);
    if (e.target.checked) ui.playChime?.();
    ui.toast(e.target.checked ? "Som sutil de notificações ativado." : "Som sutil de notificações desativado.");
  });
  root.querySelector("#setReminderLead")?.addEventListener("change", (e) => {
    settings.reminders.leadMinutes = Number(e.target.value) || 30;
    store.save(false, true);
    ui.toast(`Antecedência de lembretes: ${settings.reminders.leadMinutes} min.`);
  });
  root.querySelector("#btnTestReminder")?.addEventListener("click", async () => {
    if (typeof Notification !== "undefined") {
      if (Notification.permission === "default") {
        try { await Notification.requestPermission(); } catch (_) {}
      }
      if (Notification.permission === "granted") {
        new Notification("STAGE//OS — Teste de Lembrete", { body: "Notificações nativas estão funcionando!" });
        ui.toast("Notificação nativa enviada!");
        return;
      }
    }
    ui.toast("Notificação de teste disparada no app!");
  });

  async function refreshAutoBackupList() {
    const listEl = root.querySelector("#autoBackupList");
    if (!listEl) return;
    if (!window.electronAPI?.listAutoBackups) {
      listEl.innerHTML = `<div style="font-size:11.5px;color:var(--muted);">Backups rotativos em disco estão disponíveis no app Desktop Electron.</div>`;
      return;
    }
    try {
      const res = await window.electronAPI.listAutoBackups();
      const files = Array.isArray(res?.backups) ? res.backups : (Array.isArray(res) ? res : []);
      if (!files.length) {
        listEl.innerHTML = `<div style="font-size:11.5px;color:var(--muted);">Nenhum backup automático salvo ainda. Clique em "Backup Agora".</div>`;
        return;
      }
      listEl.innerHTML = files.map(b => {
        const fname = typeof b === "string" ? b : (b.name || b.filename || "");
        const dateStr = b.mtime ? new Date(b.mtime).toLocaleString("pt-BR") : "";
        const sizeStr = b.size ? `${Math.max(1, Math.round(b.size / 1024))} KB` : "";
        return `
          <div class="hub-row" style="padding:6px 8px;">
            <div style="min-width:0;flex:1;">
              <div class="mono" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(fname)}</div>
              ${(dateStr || sizeStr) ? `<div style="font-size:10px;color:var(--muted);">${esc([dateStr, sizeStr].filter(Boolean).join(" • "))}</div>` : ""}
            </div>
            <button type="button" class="btn btn-sm btn-ghost" data-restore-bak="${esc(fname)}" style="padding:3px 7px;font-size:11px;">${svgIcon("undo", 12)} Restaurar</button>
          </div>
        `;
      }).join("");
      listEl.querySelectorAll("[data-restore-bak]").forEach(btn => {
        btn.onclick = () => {
          const fname = btn.dataset.restoreBak;
          ui.confirmModal("Restaurar Backup?", `Substituir o banco atual pelo backup "${fname}"?`, async () => {
            try {
              const r = await window.electronAPI.restoreAutoBackup(fname);
              if (r?.ok && r.content) {
                const parsed = JSON.parse(r.content);
                if (store.replaceState(parsed, true)) ui.toast("Backup restaurado com sucesso!");
                else ui.toast("Conteúdo de backup inválido.");
              } else {
                ui.toast(r?.message || "Erro ao restaurar backup.");
              }
            } catch (err) {
              ui.toast(`Erro: ${err.message}`);
            }
          });
        };
      });
    } catch (err) {
      listEl.innerHTML = `<div style="font-size:11.5px;color:var(--danger);">Erro ao listar backups: ${esc(err.message)}</div>`;
    }
  }
  refreshAutoBackupList();

  root.querySelector("#setAutoBakEnabled")?.addEventListener("change", (e) => {
    settings.autoBackup.enabled = e.target.checked;
    store.save(false, true);
  });
  root.querySelector("#setAutoBakInterval")?.addEventListener("change", (e) => {
    settings.autoBackup.intervalMinutes = Number(e.target.value) || 30;
    store.save(false, true);
  });
  root.querySelector("#setAutoBakMax")?.addEventListener("change", (e) => {
    settings.autoBackup.maxBackups = Number(e.target.value) || 10;
    store.save(false, true);
  });
  root.querySelector("#btnRefreshBackups")?.addEventListener("click", () => refreshAutoBackupList());
  root.querySelector("#btnBackupNow")?.addEventListener("click", async () => {
    if (!window.electronAPI?.saveAutoBackup) {
      return ui.toast("Use 'Exportar JSON' no navegador (backup rotativo disponível no Electron).");
    }
    try {
      const json = JSON.stringify(store.state, null, 2);
      const res = await window.electronAPI.saveAutoBackup(json, Number(settings.autoBackup.maxBackups || 10));
      if (res?.ok) {
        settings.autoBackup.lastBackupAt = Date.now();
        store.save(false, true);
        const lbl = root.querySelector("#lblLastBak");
        if (lbl) lbl.textContent = `Último: ${new Date(settings.autoBackup.lastBackupAt).toLocaleString("pt-BR")}`;
        ui.toast("Backup local salvo!");
        refreshAutoBackupList();
      } else {
        ui.toast(res?.message || "Erro ao salvar backup local.");
      }
    } catch (err) {
      ui.toast(`Erro: ${err.message}`);
    }
  });

  // ==================== ATUALIZAÇÕES & DB HANDLERS ====================
  root.querySelector("#setAutoUpd").onchange = (e) => { settings.autoUpdate = e.target.checked; store.save(false, true); };
  root.querySelector("#setGhOwner").onchange = (e) => {
    settings.githubOwner = e.target.value.trim() || "DyFuchs";
    versionsState.fetchedOnce = false;
    store.save(false, true);
  };
  root.querySelector("#setGhRepo").onchange = (e) => {
    settings.githubRepo = e.target.value.trim() || "stageOS";
    versionsState.fetchedOnce = false;
    store.save(false, true);
  };

  root.querySelector("#btnCheckUpd").onclick = async () => {
    if (window.autoUpdater?.checkForUpdates) await window.autoUpdater.checkForUpdates(false);
    else ui.toast("Serviço de atualização indisponível.");
  };
  root.querySelector("#btnDownloadUpd")?.addEventListener("click", () => window.autoUpdater?.downloadUpdate?.());
  root.querySelector("#btnGoVersions")?.addEventListener("click", () => switchTab("versoes"));
  root.querySelector("#btnInstallUpd")?.addEventListener("click", () => {
    window.autoUpdater?.openDownloadedConfirmation?.(updaterState.version);
  });

  root.querySelector("#btnDuplicateProject")?.addEventListener("click", () => {
    const active = store.getActiveProject();
    if (!active) return ui.toast("Nenhum projeto ativo para duplicar.");
    ui.openModal("Duplicar Projeto Ativo (Nova Edição)", `
      <div class="field" style="margin-bottom:10px;">
        <label>Nome da Nova Edição / Projeto</label>
        <input type="text" id="dupProjName" value="${esc(`${active.name} — Nova Edição`)}" placeholder="Ex: Festival Neon 2028">
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px;">
        <label class="hub-row" style="cursor:pointer;">
          <span>Zerar lançamentos financeiros (manter estrutura/categorias)</span>
          <input type="checkbox" id="dupZeroFin" checked>
        </label>
        <label class="hub-row" style="cursor:pointer;">
          <span>Desmarcar tarefas concluídas (reiniciar status para A Fazer)</span>
          <input type="checkbox" id="dupResetTasks" checked>
        </label>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button type="button" class="btn btn-sm btn-ghost" id="dupCancel">Cancelar</button>
        <button type="button" class="btn btn-sm btn-neon" id="dupConfirm">${svgIcon("duplicate", 13)} Criar Nova Edição</button>
      </div>
    `, (body) => {
      body.querySelector("#dupCancel").onclick = () => ui.closeModal();
      body.querySelector("#dupConfirm").onclick = () => {
        const nextName = body.querySelector("#dupProjName").value.trim();
        if (!nextName) return ui.toast("Informe o nome da nova edição.");
        const zeroFin = body.querySelector("#dupZeroFin").checked;
        const resetTasks = body.querySelector("#dupResetTasks").checked;

        const clone = structuredClone(active);
        clone.id = "P" + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
        clone.name = nextName;
        clone.trash = [];
        clone.agentActionLog = [];
        if (zeroFin && clone.finance) {
          clone.finance.ledger = [];
          if (Array.isArray(clone.finance.workbooks)) {
            clone.finance.workbooks.forEach(wb => (wb.sheets || []).forEach(sh => { sh.rows = []; }));
          }
          if (Array.isArray(clone.finance.lots)) {
            clone.finance.lots.forEach(l => { l.sold = 0; });
          }
        }
        if (resetTasks && Array.isArray(clone.tasks)) {
          const now = Date.now();
          clone.tasks.forEach(t => {
            t.done = false;
            t.status = "todo";
            t.column = "todo";
            t.doneAt = null;
            t.timeSpentSec = 0;
            t.columnHistory = [{ col: "todo", at: now }];
            (t.subtasks || []).forEach(s => { s.done = false; });
          });
        }
        store.state.projects.unshift(clone);
        store.state.activeProjectId = clone.id;
        store.save(true);
        ui.closeModal();
        ui.toast(`Projeto "${nextName}" duplicado e ativado!`);
      };
    });
  });

  root.querySelector("#btnLoadDemo").onclick = () => { store.loadDemoPack(); ui.toast("Pacote de Demonstração carregado!"); };
  root.querySelector("#btnExportDb").onclick = async () => {
    const json = JSON.stringify(store.state, null, 2);
    if (window.electronAPI?.exportDB) {
      const res = await window.electronAPI.exportDB(json);
      if (res.ok) ui.toast("Backup salvo!");
    } else {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      a.download = "stageos_backup.json";
      a.click();
    }
  };
  root.querySelector("#btnImportDb").onclick = async () => {
    const applyImport = (rawText) => {
      try {
        const parsed = JSON.parse(rawText);
        const validation = store.validateBackup(parsed);
        if (!validation.valid) {
          ui.toast(validation.errors[0] || "Arquivo JSON inválido para o STAGE//OS.");
          return;
        }
        const s = validation.summary;
        ui.openModal("Confirmar Restauração de Backup", `
          <div class="info-banner" style="margin-bottom:12px;">
            Um <strong>snapshot automático de segurança</strong> do projeto ativo será salvo no Cofre IndexedDB antes de aplicar esta restauração.
          </div>
          <div class="kpi-grid" style="margin-bottom:12px;">
            <div class="kpi"><div class="kpi-label">Projetos</div><div class="kpi-val mono">${s.projectCount}</div></div>
            <div class="kpi"><div class="kpi-label">Tarefas</div><div class="kpi-val mono">${s.totalTasks}</div></div>
            <div class="kpi"><div class="kpi-label">Financeiro</div><div class="kpi-val mono">${s.totalLedger}</div></div>
            <div class="kpi"><div class="kpi-label">CRM / Marcos</div><div class="kpi-val mono">${s.totalCrm} / ${s.totalCalendar}</div></div>
          </div>
          <div style="font-size:12px;color:var(--muted);margin-bottom:10px;">
            <strong>Projetos encontrados:</strong> ${esc(s.projectNames.join(", "))} (${esc(formatBytes(s.bytes))})
          </div>
          ${validation.warnings.length ? `
            <div style="padding:8px 10px;border-radius:8px;background:rgba(217,119,6,0.14);border:1px solid rgba(217,119,6,0.35);font-size:12px;margin-bottom:12px;">
              ${validation.warnings.map(w => `<div>• ${esc(w)}</div>`).join("")}
            </div>
          ` : ""}
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="btn btn-ghost btn-sm" id="impCancel">Cancelar</button>
            <button type="button" class="btn btn-neon btn-sm" id="impConfirm">Restaurar Backup</button>
          </div>
        `, (body) => {
          body.querySelector("#impCancel").onclick = () => ui.closeModal();
          body.querySelector("#impConfirm").onclick = async () => {
            await store.createSnapshot("Backup automático pré-importação JSON", "auto");
            const payloadToApply = validation.mode === "workspace"
              ? parsed
              : { ...store.state, projects: [...validation.projects, ...(store.state.projects || []).filter(p => !validation.projects.some(np => np.id === p.id))], activeProjectId: validation.projects[0]?.id || store.state.activeProjectId };
            if (store.replaceState(payloadToApply, true)) {
              await store.flushPersist();
              ui.closeModal();
              ui.toast(`Backup restaurado (${s.projectCount} projeto(s))!`);
            } else {
              ui.toast("Não foi possível restaurar o backup.");
            }
          };
        });
      } catch (err) {
        ui.toast(`Erro ao ler JSON: ${err.message}`);
      }
    };
    if (window.electronAPI?.importDB) {
      const res = await window.electronAPI.importDB();
      if (res.ok && res.content) applyImport(res.content);
    } else {
      const inp = document.createElement("input");
      inp.type = "file";
      inp.accept = ".json";
      inp.onchange = () => {
        if (!inp.files?.[0]) return;
        const r = new FileReader();
        r.onload = () => applyImport(r.result);
        r.readAsText(inp.files[0]);
      };
      inp.click();
    }
  };
  root.querySelector("#btnResetDb").onclick = () => {
    ui.confirmModal("Zerar Aplicativo?", "Todos os projetos locais serão removidos e o app ficará zerado.", async () => {
      await store.createSnapshot("Backup automático pré-reset", "auto");
      store.resetAll();
      ui.toast("Aplicativo zerado! (Snapshot de segurança salvo no cofre local)");
    });
  };

  // ==================== COFRE DE SNAPSHOTS (INDEXEDDB) ====================
  const renderSnapshotVault = async () => {
    const listEl = root.querySelector("#snapshotVaultList");
    if (!listEl) return;
    const snaps = await store.listSnapshots(null);
    if (!snaps.length) {
      listEl.innerHTML = `<div style="font-size:12px;color:var(--muted);padding:8px 10px;border:1px dashed var(--border);border-radius:8px;">Nenhum snapshot salvo ainda. Clique em "Criar Snapshot" para registrar um ponto de restauração instantâneo.</div>`;
      return;
    }
    listEl.innerHTML = snaps.slice(0, 18).map((sn) => `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border:1px solid var(--border);border-radius:8px;background:rgba(255,255,255,0.02);">
        <div style="min-width:0;flex:1;">
          <div style="font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
            ${esc(sn.label)}
            <span class="chip ${sn.kind === "manual" ? "chip-cyan" : ""}" style="font-size:10px;margin-left:4px;">${sn.kind === "manual" ? "Manual" : "Auto"}</span>
          </div>
          <div class="mono" style="font-size:11px;color:var(--muted);">
            ${esc(sn.projectName)} • ${esc(new Date(sn.createdAt).toLocaleString("pt-BR"))} • ${esc(formatBytes(sn.bytes))}
          </div>
        </div>
        <div style="display:flex;gap:5px;flex-shrink:0;">
          <button type="button" class="btn btn-sm btn-ghost" data-snap-restore="${esc(sn.id)}">Restaurar</button>
          <button type="button" class="btn btn-sm btn-danger" data-snap-del="${esc(sn.id)}" aria-label="Excluir snapshot">${svgIcon("trash", 12)}</button>
        </div>
      </div>
    `).join("");

    listEl.querySelectorAll("[data-snap-restore]").forEach((btn) => {
      btn.onclick = () => {
        const sid = btn.dataset.snapRestore;
        ui.confirmModal("Restaurar Snapshot?", "Um backup automático do estado atual será criado antes da restauração. Deseja continuar?", async () => {
          const res = await store.restoreSnapshot(sid);
          if (res.ok) {
            ui.toast(`Snapshot "${res.label}" restaurado com sucesso!`);
            void renderSnapshotVault();
          } else {
            ui.toast(res.reason || "Erro ao restaurar snapshot.");
          }
        });
      };
    });
    listEl.querySelectorAll("[data-snap-del]").forEach((btn) => {
      btn.onclick = async () => {
        await store.deleteSnapshot(btn.dataset.snapDel);
        ui.toast("Snapshot removido.");
        void renderSnapshotVault();
      };
    });
  };
  void renderSnapshotVault();

  root.querySelector("#btnCreateSnapshot")?.addEventListener("click", async () => {
    const inp = root.querySelector("#snapLabelInput");
    const label = String(inp?.value || "").trim() || `Ponto Manual (${new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })})`;
    const created = await store.createSnapshot(label, "manual");
    if (created) {
      if (inp) inp.value = "";
      ui.toast(`Snapshot "${label}" salvo no cofre IndexedDB!`);
      void renderSnapshotVault();
    } else {
      ui.toast("Crie ou selecione um projeto ativo para gerar snapshot.");
    }
  });

  // ==================== DIAGNÓSTICO & SAÚDE DO SISTEMA ====================
  const renderSystemDiagnostics = (apiStatusText = "Não verificado") => {
    const body = root.querySelector("#systemDiagBody");
    if (!body) return;
    const health = store.getStorageHealth();
    const pwaState = pwaManager.getState();
    const fsInfo = health.activeProjectFirestore;
    const fsColor = fsInfo?.status === "critical" ? "#dc2626" : (fsInfo?.status === "warning" ? "#d97706" : "#16a34a");
    const projects = store.state.projects || [];
    const totalTasks = projects.reduce((s, p) => s + (p.tasks?.length || 0), 0);
    const totalCrm = projects.reduce((s, p) => s + (p.crm?.length || 0), 0);
    const totalFin = projects.reduce((s, p) => s + (p.finance?.ledger?.length || 0), 0);
    const totalTrash = projects.reduce((s, p) => s + (p.trash?.length || 0), 0);
    const totalNotifs = (store.state.notifications || []).length;
    const readNotifs = (store.state.notifications || []).filter(n => n.read).length;
    const errCount = errorLog.list().length;
    const agentApiUrl = appInfo?.agentApiUrl || "http://127.0.0.1:4789";

    const installBtn = root.querySelector("#btnInstallPwaSettings");
    if (installBtn) {
      if (pwaState.isInstalled) {
        installBtn.textContent = "App Instalado";
        installBtn.disabled = true;
      } else {
        installBtn.disabled = false;
      }
    }

    body.innerHTML = `
      <div class="kpi-grid" style="margin-bottom:10px;font-variant-numeric:tabular-nums;">
        <div class="kpi">
          <div class="kpi-label">Motor Local (Híbrido)</div>
          <div class="kpi-val mono">${esc(formatBytes(health.workspaceBytes))}</div>
          <div class="kpi-sub">${health.indexedDbSupported ? "IndexedDB ativo" : "Somente localStorage"}${health.quotaFallbackActive ? " (modo grande)" : ""}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">Payload Nuvem (Limite 1 MB)</div>
          <div class="kpi-val mono" style="color:${fsColor};">${fsInfo ? `${fsInfo.percent}%` : "—"}</div>
          <div class="kpi-sub mono">${fsInfo ? `${esc(fsInfo.formatted)} / 1.00 MB` : "Sem projeto ativo"}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">Conectividade &amp; PWA</div>
          <div class="kpi-val" style="font-size:15px;color:${pwaState.isOnline ? "#16a34a" : "#d97706"};">${pwaState.isOnline ? "Online" : "Offline"}</div>
          <div class="kpi-sub">${pwaState.swRegistered ? "Cache Offline (SW) ativo" : "Cache padrão"}${pwaState.pendingSyncCount ? ` • ${pwaState.pendingSyncCount} pendente(s)` : ""}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">Registros &amp; Memória Undo</div>
          <div class="kpi-val mono">${projects.length} / ${totalTasks}</div>
          <div class="kpi-sub">${totalCrm} CRM • ${totalFin} Fin. • Undo: ${health.undoStats.undoCount} (${esc(formatBytes(health.undoStats.bytes))})</div>
        </div>
      </div>
      ${fsInfo ? `
        <div style="margin-bottom:10px;">
          <div style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--muted);margin-bottom:4px;">
            <span>Uso do documento na nuvem (projeto ativo)</span>
            <span class="mono">${esc(fsInfo.formatted)} (${fsInfo.percent}%)</span>
          </div>
          <div style="height:6px;border-radius:999px;background:rgba(255,255,255,0.08);overflow:hidden;">
            <div style="height:100%;width:${Math.max(2, fsInfo.percent)}%;background:${fsColor};transition:width 0.2s ease;"></div>
          </div>
        </div>
      ` : ""}
      <div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;font-size:11.5px;color:var(--muted);">
        <span>Lixeira: <strong class="mono">${totalTrash}</strong> • Notificações: <strong class="mono">${totalNotifs}</strong> (${readNotifs} lidas) • Erros capturados na sessão: <strong class="mono">${errCount}</strong></span>
        <span>Agent API: <strong class="mono">${esc(apiStatusText)}</strong> (${esc(agentApiUrl)})</span>
      </div>
    `;
  };
  renderSystemDiagnostics();

  root.querySelector("#btnInstallPwaSettings")?.addEventListener("click", () => {
    void pwaManager.promptInstall();
  });

  root.querySelector("#btnExportDiagnostics")?.addEventListener("click", () => {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const report = errorLog.toReportJson({
      version: appInfo?.version || "1.2.7",
      storage: store.getStorageHealth(),
      pwa: pwaManager.getState()
    });
    downloadJsonFile(`stageos-diagnostico-${stamp}.json`, report);
    ui.toast("Relatório de diagnóstico exportado.");
  });

  root.querySelector("#btnPingAgentApi")?.addEventListener("click", async () => {
    const url = appInfo?.agentApiUrl || "http://127.0.0.1:4789";
    renderSystemDiagnostics("Verificando...");
    try {
      const r = await fetch(`${url}/health`, { method: "GET" });
      renderSystemDiagnostics(r.ok ? "Online (200 OK)" : `HTTP ${r.status}`);
    } catch (_) {
      renderSystemDiagnostics("Offline / Local");
    }
  });

  root.querySelector("#btnCleanNotifAndTrash")?.addEventListener("click", () => {
    ui.confirmModal("Limpar Lidas & Esvaziar Lixeira?", "Remover todas as notificações já lidas e esvaziar permanentemente a Lixeira dos projetos?", () => {
      store.state.notifications = (store.state.notifications || []).filter(n => !n.read);
      (store.state.projects || []).forEach(p => { p.trash = []; });
      store.purgeTrash?.();
      store.save(true);
      renderSystemDiagnostics();
      ui.toast("Notificações lidas limpas e Lixeira esvaziada!");
    });
  });
}
