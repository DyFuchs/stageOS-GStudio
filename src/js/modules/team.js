import { store } from "../store.js";
import { collab } from "../collab.js";
import { esc, parseLocalDate } from "../utils/helpers.js";
import { svgIcon } from "../utils/icons.js";
import { moduleLifecycle } from "../utils/lifecycle.js";
import { mountRichTextEditor, renderRichHtml } from "../utils/richtext.js";
import { openFloatingWindow, closeFloatingWindow } from "../utils/window-manager.js";
import { openDirectMessageWith } from "./ai-chat.js";
import { openTaskModal } from "./tasks.js";

let teamSubTab = "members"; // "members" | "board" | "roles"
let connectFromNodeId = null;
let boardCam = { x: 60, y: 40, scale: 1 };
let lastTeamMount = null;

const STICKY_COLORS = [
  { name: "Amarelo", bg: "#fef08a" },
  { name: "Menta",   bg: "#a7f3d0" },
  { name: "Rosa",    bg: "#fbcfe8" },
  { name: "Azul",    bg: "#bae6fd" },
  { name: "Lavanda", bg: "#ddd6fe" },
  { name: "Pêssego", bg: "#fed7aa" }
];

const STICKY_FONTS = [
  { id: "sans", label: "Inter (Limpa)", css: "var(--font-sans)" },
  { id: "mono", label: "Mono (Técnica)", css: "var(--font-mono)" },
  { id: "serif", label: "Serif (Editorial)", css: "Georgia, serif" },
  { id: "hand", label: "Manuscrita", css: "'Comic Sans MS', 'Segoe Print', cursive" }
];

const PRESENCE_STATES = [
  { id: "Confirmado",  cls: "chip-blue" },
  { id: "No Local",    cls: "chip-cyan" },
  { id: "Em Trânsito", cls: "chip-warn" },
  { id: "Folga",       cls: "" }
];

const ROLE_HIERARCHY = {
  admin: 4,
  moderator: 3,
  member: 2,
  viewer: 1
};

const ROLE_OPTIONS = [
  { id: "admin",     label: "Admin",        short: "Admin",        icon: "shield" },
  { id: "moderator", label: "Moderador",    short: "Moderador",    icon: "shield" },
  { id: "member",    label: "Membro",       short: "Membro",       icon: "user" },
  { id: "viewer",    label: "Visualizador", short: "Visualizador", icon: "eye" }
];

const ALL_PERMS = [
  ["canInvite",         "Convidar membros"],
  ["canKick",           "Remover membros"],
  ["canManageRoles",    "Gerenciar cargos"],
  ["canEditMessages",   "Editar mensagens"],
  ["canDeleteMessages", "Excluir mensagens"],
  ["canCreateChats",    "Criar grupos em Mensagens"],
  ["canManageBoard",    "Editar Mural & Mind Map"],
  ["canViewAnalytics",  "Visualizar métricas"],
  ["canExportData",     "Exportar dados"]
];

const DEFAULT_ROLE_PERMS = {
  admin: {
    canInvite: true, canKick: true, canManageRoles: true, canEditMessages: true,
    canDeleteMessages: true, canCreateChats: true, canManageBoard: true, canViewAnalytics: true, canExportData: true
  },
  moderator: {
    canInvite: true, canKick: true, canManageRoles: true, canEditMessages: true,
    canDeleteMessages: true, canCreateChats: true, canManageBoard: true, canViewAnalytics: true, canExportData: false
  },
  member: {
    canInvite: false, canKick: false, canManageRoles: false, canEditMessages: true,
    canDeleteMessages: false, canCreateChats: true, canManageBoard: true, canViewAnalytics: true, canExportData: false
  },
  viewer: {
    canInvite: false, canKick: false, canManageRoles: false, canEditMessages: false,
    canDeleteMessages: false, canCreateChats: false, canManageBoard: false, canViewAnalytics: true, canExportData: false
  }
};

function getRoleLevel(role) {
  return ROLE_HIERARCHY[role] || 1;
}

function getRoleLabel(role) {
  return ROLE_OPTIONS.find(r => r.id === role)?.label || "👤 Membro";
}

function getRoleBadgeStyle(role) {
  if (role === "moderator") {
    return `background:rgba(168,85,247,0.18);color:#d8b4fe;border:1px solid rgba(168,85,247,0.45);`;
  }
  return "";
}

function openExternalUrl(url) {
  if (!url) return;
  const full = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  if (window.electronAPI?.openExternal) window.electronAPI.openExternal(full);
  else window.open(full, "_blank", "noopener,noreferrer");
}

function ensureTeam(proj) {
  if (!proj.team) {
    proj.team = {
      activities: [],
      board: { nodes: [], edges: [] },
      roles: structuredClone(DEFAULT_ROLE_PERMS),
      members: []
    };
  }
  if (!Array.isArray(proj.team.activities)) proj.team.activities = [];
  if (!proj.team.board) proj.team.board = { nodes: [], edges: [] };
  if (!Array.isArray(proj.team.board.nodes)) proj.team.board.nodes = [];
  if (!Array.isArray(proj.team.board.edges)) proj.team.board.edges = [];
  if (!proj.team.roles) proj.team.roles = structuredClone(DEFAULT_ROLE_PERMS);
  for (const rKey of Object.keys(DEFAULT_ROLE_PERMS)) {
    proj.team.roles[rKey] = { ...DEFAULT_ROLE_PERMS[rKey], ...(proj.team.roles[rKey] || {}) };
  }
  if (!Array.isArray(proj.team.members)) proj.team.members = [];

  // Sync local identity into team.members — ADMIN apenas para o host/proprietário.
  const selfId = store.session.userId || store.session.sessionId;
  const meName = store.session.name || "Produtor(a)";
  const u = store.state.user || {};
  const primaryUserId = store.getAccounts?.().list?.[0]?.userId || null;
  const hostIdentity = collab.isHost || proj.hostId === selfId || (!proj.hostId && (!primaryUserId || primaryUserId === selfId));
  let meMember = proj.team.members.find(m =>
    (m.userId && m.userId === selfId) ||
    m.isLocalOwner ||
    (!m.claimed && (m.name === meName || m.id === meName))
  );
  const localProfile = {
    userId: selfId,
    claimed: true,
    name: meName,
    color: store.session.color || u.color || "#00f0b5",
    email: u.email || store.session.email || "",
    bio: u.bio || "",
    avatar: u.avatar || store.session.avatar || "",
    socials: structuredClone(u.socials || []),
    contacts: structuredClone(u.contacts || { phone: "", whatsapp: "", website: "" }),
    pixKey: u.pixKey || "",
    github: u.github || ""
  };

  if (!meMember) {
    const hasAdmin = proj.team.members.some(m => m.role === "admin");
    meMember = {
      id: selfId,
      role: hostIdentity && (!hasAdmin || proj.hostId === selfId) ? "admin" : "member",
      isLocalOwner: hostIdentity,
      permOverrides: {},
      presence: "Confirmado",
      ...localProfile
    };
    proj.team.members.unshift(meMember);
  } else {
    if (!meMember.userId) meMember.userId = selfId;
    if (meMember.claimed === false) meMember.claimed = true;
    if (hostIdentity && meMember.role !== "admin" && !proj.team.members.some(m => m.role === "admin" && m !== meMember)) {
      meMember.role = "admin";
    }
    if (hostIdentity) meMember.isLocalOwner = true;
    Object.assign(meMember, localProfile);
    if (proj.hostId === selfId) meMember.role = "admin";
    if (!meMember.permOverrides || typeof meMember.permOverrides !== "object") meMember.permOverrides = {};
    if (!Array.isArray(meMember.aliases)) meMember.aliases = [];
  }

  // Sync online peers into member directory if missing (identidade por userId)
  for (const [peerId, p] of collab.peers.entries()) {
    const pName = p.user?.name;
    if (!pName) continue;
    const peerUserId = p.user?.userId || p.user?.id || peerId;
    const profile = collab.getProfile?.(peerUserId) || {};
    let existing = proj.team.members.find(m =>
      (m.userId && m.userId === peerUserId) || m.peerId === peerId || (!m.userId && m.name === pName)
    );
    if (!existing) {
      proj.team.members.push({
        id: peerUserId,
        userId: peerUserId,
        peerId,
        claimed: true,
        aliases: [],
        name: pName,
        color: p.user?.color || "#ff2a85",
        avatar: profile.avatar || p.user?.avatar || "",
        bio: profile.bio || p.user?.bio || "",
        role: "member",
        permOverrides: {}
      });
    } else {
      existing.peerId = peerId;
      if (!existing.userId) existing.userId = peerUserId;
      if (p.user?.color) existing.color = p.user.color;
      const avatar = profile.avatar || p.user?.avatar;
      if (avatar) existing.avatar = avatar;
      if (!existing.permOverrides || typeof existing.permOverrides !== "object") existing.permOverrides = {};
      if (!Array.isArray(existing.aliases)) existing.aliases = [];
    }
  }

  return proj.team;
}

function getOnlinePeerForMember(member) {
  if (!member) return null;
  for (const [peerId, peer] of collab.peers.entries()) {
    if (
      peerId === member.peerId ||
      peer.user?.name === member.name ||
      peerId === member.id
    ) {
      return { peerId, peer };
    }
  }
  return null;
}

function isLocalMember(member) {
  if (!member) return false;
  const selfId = store.session.userId || store.session.sessionId;
  return Boolean(
    (member.userId && member.userId === selfId) ||
    member.isLocalOwner ||
    (member.claimed !== true && !member.userId && (member.name === store.session.name || member.id === store.session.name))
  );
}

function getViewerRole(team) {
  const selfId = store.session.userId || store.session.sessionId;
  const myMember = team.members.find(m =>
    (m.userId && m.userId === selfId) || m.isLocalOwner
  );
  if (myMember?.role) return myMember.role;
  // Nunca promove convidado a admin por padrão.
  return collab.isHost ? "admin" : "member";
}

function canKickMember(member, team) {
  if (!member) return false;
  if (isLocalMember(member)) return false;
  const viewerRole = getViewerRole(team);
  if (viewerRole !== "admin" && viewerRole !== "moderator") return false;
  const admins = team.members.filter(m => m.role === "admin");
  if (member.role === "admin" && admins.length <= 1) return false;
  return viewerRole === "admin" || getRoleLevel(member.role || "member") < getRoleLevel(viewerRole);
}

function deleteTeamMember(member, team, ui) {
  const proj = store.getActiveProject();
  if (!proj || !member) return;
  if (!canKickMember(member, team)) {
    ui?.toast?.("Você não tem permissão para remover este membro.");
    return;
  }
  const doDelete = () => {
    store.pushUndoSnapshot(`Excluir membro ${member.name}`);
    proj.team.members = team.members.filter(m => m !== member);
    (proj.tasks || []).forEach(t => {
      if (Array.isArray(t.owners)) t.owners = t.owners.filter(o => o !== member.name);
      if (t.owner === member.name) t.owner = "";
    });
    logTeamActivity(`removeu ${member.name} da equipe`);
    collab.send({ type: "member-delete", userId: member.userId || null, memberId: member.id, name: member.name });
    store.save(true);
    ui?.toast?.(`${member.name} removido da equipe.`);
    if (store.state.activeModule === "team" && lastTeamMount) renderTeam(lastTeamMount.root, lastTeamMount.ui);
  };
  if (ui?.confirmModal) {
    ui.confirmModal("Remover membro?", `Remover ${member.name} da equipe deste projeto? As tarefas dele ficarão sem responsável.`, doDelete);
  } else if (window.confirm(`Remover ${member.name} da equipe?`)) {
    doDelete();
  }
}

function claimMemberForMe(member, team, ui) {
  const proj = store.getActiveProject();
  if (!proj || !member) return;
  const selfId = store.session.userId || store.session.sessionId;
  const u = store.state.user || {};
  const prevName = member.name;
  member.userId = selfId;
  member.claimed = true;
  member.isLocalOwner = Boolean(collab.isHost);
  member.name = store.session.name;
  member.email = u.email || member.email || "";
  member.avatar = u.avatar || member.avatar || "";
  member.bio = u.bio || member.bio || "";
  member.aliases = Array.from(new Set([...(member.aliases || []), prevName].filter(Boolean)));
  (proj.tasks || []).forEach(t => {
    if (Array.isArray(t.owners)) t.owners = t.owners.map(o => o === prevName ? member.name : o);
    if (t.owner === prevName) t.owner = member.name;
  });
  logTeamActivity(`vinculou o perfil "${prevName}" à própria conta`);
  collab.send({ type: "member-claim", userId: selfId, memberId: member.id, name: member.name, prevName });
  store.save(true);
  ui?.toast?.(`Perfil vinculado à sua conta como ${member.name}.`);
  if (store.state.activeModule === "team" && lastTeamMount) renderTeam(lastTeamMount.root, lastTeamMount.ui);
}

function getEffectiveMemberPerm(team, member, permKey) {
  if (member?.permOverrides && typeof member.permOverrides[permKey] === "boolean") {
    return member.permOverrides[permKey];
  }
  const rolePerms = team.roles?.[member?.role || "member"] || DEFAULT_ROLE_PERMS.member;
  return Boolean(rolePerms[permKey]);
}

function renderAvatarHtml(member, size = 44) {
  const name = member?.name || member?.id || "M";
  const initials = esc(name.trim().slice(0, 2).toUpperCase());
  const color = esc(member?.color || "#00f0b5");
  const remote = member?.userId ? collab.getProfile?.(member.userId) : null;
  const localAvatar = isLocalMember(member) ? (store.state.user?.avatar || store.session.avatar || "") : "";
  const av = String(localAvatar || member?.avatar || remote?.avatar || "").trim();
  if (av && /^(https?:\/\/|data:image\/)/i.test(av)) {
    return `<img src="${esc(av)}" alt="${esc(name)}" style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;border:2px solid ${color};flex-shrink:0;display:block;">`;
  }
  return `<span class="user-avatar" style="width:${size}px;height:${size}px;background:${color};font-size:${Math.round(size * 0.36)}px;flex-shrink:0;">${initials}</span>`;
}

/**
 * Safe redirect for any legacy caller still referencing openNewGroupModal from team.js.
 * Chat & Grupos now lives exclusively inside Mensagens (ai-chat.js).
 */
export function openNewGroupModal(ui) {
  if (typeof window.navigateTo === "function") {
    window.navigateTo("ai");
  } else {
    store.state.activeModule = "ai";
    store.save(false);
  }
  ui?.toast?.("Grupos e chats foram unificados na aba Mensagens!");
}

export function handleIncomingTeamEvent(msg) {
  const proj = store.getActiveProject();
  if (!proj || !msg) return;
  const team = ensureTeam(proj);

  if (msg.type === "member-delete") {
    const before = team.members.length;
    team.members = team.members.filter(m =>
      m.id !== msg.memberId &&
      m.userId !== msg.userId &&
      !(!m.userId && m.name === msg.name)
    );
    if (team.members.length !== before) store.save(false, true);
  } else if (msg.type === "member-claim" && msg.userId) {
    const m = team.members.find(x => x.id === msg.memberId || x.name === msg.prevName);
    if (m) {
      m.userId = msg.userId;
      m.claimed = true;
      if (msg.prevName) m.aliases = Array.from(new Set([...(m.aliases || []), msg.prevName]));
      store.save(false, true);
    }
  }

  if (msg.type === "team-perm-change" && msg.role && msg.perms) {
    team.roles[msg.role] = { ...(team.roles[msg.role] || {}), ...msg.perms };
    store.save(false, true);
  } else if (msg.type === "team-role-assign" && msg.memberId && msg.role) {
    const m = team.members.find(x => x.id === msg.memberId || x.name === msg.memberId);
    if (m) {
      m.role = msg.role;
      if (msg.permOverrides && typeof msg.permOverrides === "object") {
        m.permOverrides = { ...(m.permOverrides || {}), ...msg.permOverrides };
      }
      store.save(false, true);
    }
  }

  if (store.state.activeModule === "team" && lastTeamMount) {
    renderTeam(lastTeamMount.root, lastTeamMount.ui);
  }
}

export function logTeamActivity(text) {
  const proj = store.getActiveProject();
  if (!proj) return;
  const team = ensureTeam(proj);
  team.activities.unshift({
    id: "ACT" + Date.now().toString(36),
    user: store.session.name,
    color: store.session.color,
    text,
    ts: new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
  });
  if (team.activities.length > 60) team.activities.length = 60;
}

// ==================== MEMBER EVENT CONTROLS MODAL ====================
function getPeerPrefsKey(member) {
  const online = getOnlinePeerForMember(member);
  return online?.peerId || member.peerId || member.id || member.name;
}

function getMemberCollabOverride(member) {
  const prefs = collab.getPrefs();
  if (!prefs.peerOverrides || typeof prefs.peerOverrides !== "object") prefs.peerOverrides = {};
  if (!prefs.mutedPeers || typeof prefs.mutedPeers !== "object") prefs.mutedPeers = {};
  const key = getPeerPrefsKey(member);
  const muted = Boolean(prefs.mutedPeers[key] || prefs.mutedPeers[member.name]);
  const ov = prefs.peerOverrides[key] || prefs.peerOverrides[member.name] || {};
  return {
    key,
    muted,
    highlights: ov.highlights !== undefined ? ov.highlights : !muted,
    textSelection: ov.textSelection !== undefined ? ov.textSelection : !muted,
    cursors: ov.cursors !== undefined ? ov.cursors : !muted,
    remoteWindows: ov.remoteWindows !== undefined ? ov.remoteWindows : !muted
  };
}

function openMemberEventsModal(member, ui) {
  if (isLocalMember(member)) {
    return ui.toast("Os controles de overlay se aplicam aos demais membros da equipe.");
  }
  const st = getMemberCollabOverride(member);

  ui.openModal(`Eventos Multiplayer — ${member.name}`, `
    <p style="margin:0 0 10px;font-size:12.5px;color:var(--muted);">
      Escolha individualmente quais eventos visuais em tempo real deseja exibir para <strong>${esc(member.name)}</strong>:
    </p>
    <div style="display:flex;flex-direction:column;gap:8px;">
      <label style="display:flex;justify-content:space-between;align-items:center;padding:8px 11px;border:1px solid var(--border);border-radius:9px;cursor:pointer;">
        <span style="display:inline-flex;align-items:center;gap:7px;">${svgIcon("eye", 14)} Highlights (foco em elementos)</span>
        <input type="checkbox" id="mevHl" ${st.highlights ? "checked" : ""}>
      </label>
      <label style="display:flex;justify-content:space-between;align-items:center;padding:8px 11px;border:1px solid var(--border);border-radius:9px;cursor:pointer;">
        <span style="display:inline-flex;align-items:center;gap:7px;">${svgIcon("edit", 14)} Seleções de texto</span>
        <input type="checkbox" id="mevSel" ${st.textSelection ? "checked" : ""}>
      </label>
      <label style="display:flex;justify-content:space-between;align-items:center;padding:8px 11px;border:1px solid var(--border);border-radius:9px;cursor:pointer;">
        <span style="display:inline-flex;align-items:center;gap:7px;">${svgIcon("cursor", 14)} Cursores ao vivo</span>
        <input type="checkbox" id="mevCur" ${st.cursors ? "checked" : ""}>
      </label>
      <label style="display:flex;justify-content:space-between;align-items:center;padding:8px 11px;border:1px solid var(--border);border-radius:9px;cursor:pointer;">
        <span style="display:inline-flex;align-items:center;gap:7px;">${svgIcon("windows", 14)} Janelas remotas (co-edição)</span>
        <input type="checkbox" id="mevWin" ${st.remoteWindows ? "checked" : ""}>
      </label>
      <label style="display:flex;justify-content:space-between;align-items:center;padding:8px 11px;border:1px solid rgba(251,113,133,0.4);border-radius:9px;background:rgba(251,113,133,0.08);cursor:pointer;margin-top:4px;">
        <span style="display:inline-flex;align-items:center;gap:7px;">${svgIcon("alert", 14)} Silenciar todos os eventos deste membro</span>
        <input type="checkbox" id="mevMuteAll" ${st.muted ? "checked" : ""}>
      </label>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
      <button type="button" class="btn btn-ghost btn-sm" id="mevCancel">Cancelar</button>
      <button type="button" class="btn btn-neon btn-sm" id="mevSave">Salvar Preferências</button>
    </div>
  `, (body) => {
    const cHl = body.querySelector("#mevHl");
    const cSel = body.querySelector("#mevSel");
    const cCur = body.querySelector("#mevCur");
    const cWin = body.querySelector("#mevWin");
    const cMute = body.querySelector("#mevMuteAll");

    cMute.onchange = () => {
      const off = cMute.checked;
      cHl.checked = !off;
      cSel.checked = !off;
      cCur.checked = !off;
      cWin.checked = !off;
    };
    [cHl, cSel, cCur, cWin].forEach(c => {
      c.onchange = () => {
        cMute.checked = !cHl.checked && !cSel.checked && !cCur.checked && !cWin.checked;
      };
    });

    body.querySelector("#mevCancel").onclick = () => ui.closeModal();
    body.querySelector("#mevSave").onclick = () => {
      const prefs = collab.getPrefs();
      prefs.peerOverrides = prefs.peerOverrides || {};
      prefs.mutedPeers = prefs.mutedPeers || {};

      const nextOv = {
        highlights: cHl.checked,
        textSelection: cSel.checked,
        cursors: cCur.checked,
        remoteWindows: cWin.checked
      };
      const allOff = cMute.checked || (!nextOv.highlights && !nextOv.textSelection && !nextOv.cursors && !nextOv.remoteWindows);
      const keys = [...new Set([st.key, member.peerId, member.name].filter(Boolean))];

      keys.forEach(k => {
        prefs.peerOverrides[k] = { ...nextOv };
        if (allOff) prefs.mutedPeers[k] = true;
        else delete prefs.mutedPeers[k];
      });

      store.save(false, true);
      collab.renderHighlights?.();
      collab.renderCursors?.();
      collab.renderRemoteWindows?.();
      collab.renderHub?.();
      ui.closeModal();
      ui.toast(`Preferências de eventos atualizadas para ${member.name}.`);
    };
  });
}

// ==================== MEMBER CONTACTS MODAL ====================
function openMemberContactsModal(member, ui) {
  const contacts = member.contacts || {};
  const socials = Array.isArray(member.socials) ? member.socials.filter(s => s?.url) : [];
  const phoneClean = String(contacts.whatsapp || contacts.phone || "").replace(/\D/g, "");
  const hasAny = Boolean(member.email || contacts.phone || contacts.whatsapp || contacts.website || member.pixKey || member.github || socials.length);

  ui.openModal(`Contatos — ${member.name}`, `
    ${hasAny ? `
      <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px;">
        ${member.email ? `<div class="hub-row"><span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("mail", 13)} E-mail</span><strong class="mono" style="font-size:12px;">${esc(member.email)}</strong></div>` : ""}
        ${contacts.phone ? `<div class="hub-row"><span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("phone", 13)} Telefone</span><strong class="mono" style="font-size:12px;">${esc(contacts.phone)}</strong></div>` : ""}
        ${contacts.whatsapp ? `
          <div class="hub-row">
            <span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("messages", 13)} WhatsApp</span>
            <div style="display:flex;align-items:center;gap:6px;">
              <strong class="mono" style="font-size:12px;">${esc(contacts.whatsapp)}</strong>
              ${phoneClean ? `<button type="button" class="btn btn-sm btn-neon" data-mc-open="https://wa.me/${esc(phoneClean)}">Abrir ${svgIcon("external", 11)}</button>` : ""}
            </div>
          </div>
        ` : ""}
        ${contacts.website ? `<div class="hub-row"><span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("globe", 13)} Site</span><button type="button" class="btn btn-sm btn-ghost" data-mc-open="${esc(contacts.website)}">${esc(contacts.website)} ${svgIcon("external", 11)}</button></div>` : ""}
        ${member.pixKey ? `
          <div class="hub-row">
            <span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("zap", 13)} PIX</span>
            <div style="display:flex;align-items:center;gap:6px;">
              <strong class="mono" style="font-size:12px;">${esc(member.pixKey)}</strong>
              <button type="button" class="btn btn-sm btn-ghost" id="btnCopyMemberPix" title="Copiar PIX">${svgIcon("copy", 13)}</button>
            </div>
          </div>
        ` : ""}
        ${member.github ? `<div class="hub-row"><span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("link", 13)} GitHub</span><button type="button" class="btn btn-sm btn-ghost" data-mc-open="${esc(/^https?:\/\//i.test(member.github) ? member.github : `https://github.com/${member.github.replace(/^@/, "")}`)}">${esc(member.github)} ${svgIcon("external", 11)}</button></div>` : ""}
        ${socials.length ? `
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:4px;">
            ${socials.map(s => `<button type="button" class="btn btn-sm" data-mc-open="${esc(s.url)}">${svgIcon("link", 12)} ${esc(s.label || s.type || "Link")} ${svgIcon("external", 11)}</button>`).join("")}
          </div>
        ` : ""}
      </div>
    ` : `<p style="color:var(--muted);font-size:13px;margin:0 0 12px;">Nenhum contato preenchido no perfil de <strong>${esc(member.name)}</strong> ainda.</p>`}
    <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
      <button type="button" class="btn btn-sm btn-neon" id="btnSearchCrmMember">${svgIcon("search", 13)} Buscar "${esc(member.name)}" no CRM</button>
      <button type="button" class="btn btn-sm btn-ghost" id="btnCloseMc">Fechar</button>
    </div>
  `, (body) => {
    body.querySelector("#btnCloseMc").onclick = () => ui.closeModal();
    body.querySelector("#btnSearchCrmMember").onclick = () => {
      ui.closeModal();
      window.navigateTo?.("crm", null, { crmSearch: member.name });
    };
    body.querySelector("#btnCopyMemberPix")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(member.pixKey || "");
        ui.toast("Chave PIX copiada!");
      } catch (_) {
        ui.toast("Não foi possível copiar automaticamente.");
      }
    });
    body.querySelectorAll("[data-mc-open]").forEach(btn => {
      btn.onclick = () => openExternalUrl(btn.dataset.mcOpen);
    });
  });
}

// ==================== 6 ACTION BUTTONS HELPER ====================
function buildMemberActionButtonsHtml(member) {
  const idAttr = esc(member.id || member.name);
  return `
    <div class="member-action-bar" style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
      <button type="button" class="icon-btn" style="width:30px;height:30px;display:grid;place-items:center;padding:0;" data-mact="dm" data-mid="${idAttr}" title="Mensagem Privada">${svgIcon("mail", 14)}</button>
      <button type="button" class="icon-btn" style="width:30px;height:30px;display:grid;place-items:center;padding:0;" data-mact="tasks" data-mid="${idAttr}" title="Ver Tarefas de ${esc(member.name)}">${svgIcon("check-circle", 14)}</button>
      <button type="button" class="icon-btn" style="width:30px;height:30px;display:grid;place-items:center;padding:0;" data-mact="goto" data-mid="${idAttr}" title="Ir até onde ${esc(member.name)} está">${svgIcon("map-pin", 14)}</button>
      <button type="button" class="icon-btn" style="width:30px;height:30px;display:grid;place-items:center;padding:0;" data-mact="contacts" data-mid="${idAttr}" title="Ver Contatos / CRM">${svgIcon("phone", 14)}</button>
      <button type="button" class="icon-btn" style="width:30px;height:30px;display:grid;place-items:center;padding:0;" data-mact="newtask" data-mid="${idAttr}" title="Criar Tarefa Atribuída para ${esc(member.name)}">${svgIcon("plus", 14)}</button>
      <button type="button" class="icon-btn" style="width:30px;height:30px;display:grid;place-items:center;padding:0;" data-mact="events" data-mid="${idAttr}" title="Gerenciar Eventos Multiplayer deste membro">${svgIcon("sliders", 14)}</button>
    </div>
  `;
}

function handleMemberAction(action, member, ui) {
  if (!member) return;
  if (action === "dm") {
    openDirectMessageWith(member.name, ui);
  } else if (action === "tasks") {
    window.navigateTo?.("tasks", null, { ownerFilter: member.name });
  } else if (action === "goto") {
    if (isLocalMember(member)) {
      return ui.toast("Você já está nesta visualização!");
    }
    const online = getOnlinePeerForMember(member);
    if (!online) {
      return ui.toast(`${member.name} está offline no momento.`);
    }
    collab.jumpToPeer(online.peerId);
  } else if (action === "contacts") {
    openMemberContactsModal(member, ui);
  } else if (action === "newtask") {
    openTaskModal(null, ui, { prefillOwner: member.name });
  } else if (action === "events") {
    openMemberEventsModal(member, ui);
  }
}

// ==================== FULL MEMBER PROFILE FLOATING WINDOW ====================
function getMemberAssignedTasks(proj, memberName) {
  const target = String(memberName || "").trim().toLowerCase();
  if (!target) return [];
  return (proj?.tasks || []).filter(t => {
    const owners = Array.isArray(t.owners) && t.owners.length
      ? t.owners
      : (t.owner ? String(t.owner).split(/[,/]/).map(s => s.trim()) : []);
    return owners.some(o => String(o).trim().toLowerCase() === target);
  });
}

function getMemberAssignedTags(assignedTasks, member) {
  const set = new Set();
  (member?.tags || []).forEach(tg => { if (tg) set.add(String(tg).trim()); });
  assignedTasks.forEach(t => {
    (t.tags || []).forEach(tg => { if (tg) set.add(String(tg).trim()); });
  });
  return Array.from(set);
}

function openMemberProfileWindow(member, team, ui) {
  const proj = store.getActiveProject();
  if (!proj || !member) return;

  const slug = String(member.id || member.name).toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const winId = `member-profile-${slug}`;
  let activeProfileTab = "overview"; // "overview" | "perms"

  openFloatingWindow({
    id: winId,
    kind: "member-profile",
    title: member.name || member.id,
    subtitle: getRoleLabel(member.role || "member"),
    icon: svgIcon("user", 15),
    accent: member.color || "var(--neon-cyan)",
    width: 630,
    height: 600,
    minWidth: 420,
    minHeight: 380,
    renderBody: (bodyEl) => {
      const renderProfileContent = () => {
        const curProj = store.getActiveProject() || proj;
        const curTeam = ensureTeam(curProj);
        const curMember = curTeam.members.find(m => m.id === member.id || m.name === member.name) || member;
        const online = getOnlinePeerForMember(curMember);
        const isMe = isLocalMember(curMember);
        const isOnline = isMe || Boolean(online);

        const viewerRole = getViewerRole(curTeam);
        const viewerLevel = getRoleLevel(viewerRole);
        const targetLevel = getRoleLevel(curMember.role || "member");
        const viewerCanSeePermsTab = viewerRole === "admin" || viewerRole === "moderator";
        const canEditTarget = viewerCanSeePermsTab && !isMe && viewerLevel > targetLevel;
        const assignableRoles = ROLE_OPTIONS.filter(r => getRoleLevel(r.id) < viewerLevel);

        const assignedTasks = getMemberAssignedTasks(curProj, curMember.name);
        const assignedTags = getMemberAssignedTags(assignedTasks, curMember);
        const memberActivities = (curTeam.activities || []).filter(a => a.user === curMember.name).slice(0, 12);
        const contacts = curMember.contacts || {};
        const socials = Array.isArray(curMember.socials) ? curMember.socials.filter(s => s?.url) : [];
        const waDigits = String(contacts.whatsapp || contacts.phone || "").replace(/\D/g, "");

        bodyEl.innerHTML = `
          <div style="display:flex;flex-direction:column;gap:12px;">
            <!-- Hero Header -->
            <div style="display:flex;align-items:flex-start;gap:14px;flex-wrap:wrap;padding:12px;border:1px solid var(--border);border-radius:12px;background:rgba(255,255,255,0.025);">
              ${renderAvatarHtml(curMember, 64)}
              <div style="flex:1;min-width:200px;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <strong style="font-size:17px;font-family:var(--font-display);">${esc(curMember.name)}</strong>
                  ${isMe ? `<span class="chip chip-cyan">Você</span>` : ""}
                  <span class="role-badge ${esc(curMember.role || "member")}" style="${getRoleBadgeStyle(curMember.role)}">${esc(getRoleLabel(curMember.role || "member"))}</span>
                  <span class="chip ${isOnline ? "chip-cyan" : ""}" style="font-size:10px;">
                    <span style="width:7px;height:7px;border-radius:50%;background:${isOnline ? "#22c55e" : "#64748b"};display:inline-block;"></span>
                    ${isOnline ? "Online" : "Offline"}
                  </span>
                </div>
                <div style="font-size:12.5px;color:var(--muted);margin-top:6px;line-height:1.5;">
                  ${curMember.bio ? renderRichHtml(curMember.bio) : `<em>Sem bio cadastrada.</em>`}
                </div>
                <div style="margin-top:10px;">
                  ${buildMemberActionButtonsHtml(curMember)}
                  ${(!curMember.claimed && !curMember.userId) ? `<button type="button" class="btn btn-sm btn-neon" id="mpClaim" style="margin-left:6px;">${svgIcon("user", 12)} Este é você? Vincular perfil</button>` : ""}
                  ${canKickMember(curMember, curTeam) ? `<button type="button" class="btn btn-sm btn-danger" id="mpKick" style="margin-left:6px;">${svgIcon("trash", 12)} Remover da equipe</button>` : ""}
                </div>
              </div>
            </div>

            <!-- Profile Sub-tabs -->
            ${viewerCanSeePermsTab ? `
              <div class="seg-control" style="align-self:flex-start;">
                <button type="button" class="seg-btn ${activeProfileTab === "overview" ? "active" : ""}" data-ptab="overview" style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("user", 13)} Perfil &amp; Atividades</button>
                <button type="button" class="seg-btn ${activeProfileTab === "perms" ? "active" : ""}" data-ptab="perms" style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("shield", 13)} Permissões do Membro</button>
              </div>
            ` : ""}

            ${activeProfileTab === "perms" && viewerCanSeePermsTab ? `
              <div class="card" style="margin-bottom:0;">
                <h3 style="margin-bottom:10px;justify-content:flex-start;">${svgIcon("shield", 15)} Permissões de ${esc(curMember.name)}</h3>
                ${!canEditTarget ? `
                  <div class="info-banner" style="margin-bottom:10px;">
                    ${isMe
                      ? "Você está visualizando o seu próprio perfil. Alterações no próprio cargo são restritas para evitar perda de acesso."
                      : `Seu cargo (${esc(getRoleLabel(viewerRole))}) só pode gerenciar membros com cargo estritamente inferior na hierarquia.`}
                  </div>
                ` : `
                  <div class="field" style="margin-bottom:12px;max-width:280px;">
                    <label>Cargo do Membro (limitado ao seu nível)</label>
                    <select id="mpRoleSelect">
                      ${assignableRoles.map(r => `<option value="${r.id}" ${curMember.role === r.id ? "selected" : ""}>${r.label}</option>`).join("")}
                    </select>
                  </div>
                `}

                <div class="section-micro"><span>PERMISSÕES GRANULARES DO MEMBRO</span></div>
                <div style="display:flex;flex-direction:column;gap:6px;">
                  ${ALL_PERMS.map(([pKey, pLabel]) => {
                    const viewerHasPerm = getEffectiveMemberPerm(curTeam, { role: viewerRole }, pKey);
                    const effective = getEffectiveMemberPerm(curTeam, curMember, pKey);
                    const disabled = !canEditTarget || !viewerHasPerm;
                    return `
                      <label style="display:flex;justify-content:space-between;align-items:center;padding:7px 10px;border:1px solid var(--border);border-radius:8px;opacity:${disabled ? 0.6 : 1};cursor:${disabled ? "not-allowed" : "pointer"};">
                        <span style="font-size:12.5px;">${esc(pLabel)}</span>
                        <input type="checkbox" data-mp-perm="${pKey}" ${effective ? "checked" : ""} ${disabled ? "disabled" : ""}>
                      </label>
                    `;
                  }).join("")}
                </div>
              </div>
            ` : `
              <!-- Contatos, PIX, GitHub & Redes -->
              <div class="card" style="margin-bottom:0;">
                <h3 style="margin-bottom:8px;justify-content:flex-start;">${svgIcon("phone", 14)} Contatos, PIX &amp; Redes</h3>
                <div class="grid-2" style="gap:8px;font-size:12.5px;">
                  <div class="hub-row"><span style="display:inline-flex;align-items:center;gap:5px;">${svgIcon("mail", 12)} E-mail</span><span class="mono" style="font-size:11.5px;">${esc(curMember.email || "—")}</span></div>
                  <div class="hub-row"><span style="display:inline-flex;align-items:center;gap:5px;">${svgIcon("phone", 12)} Telefone</span><span class="mono" style="font-size:11.5px;">${esc(contacts.phone || "—")}</span></div>
                  <div class="hub-row">
                    <span style="display:inline-flex;align-items:center;gap:5px;">${svgIcon("messages", 12)} WhatsApp</span>
                    ${waDigits
                      ? `<button type="button" class="btn btn-sm btn-ghost" style="padding:2px 6px;" data-mp-open="https://wa.me/${esc(waDigits)}">${esc(contacts.whatsapp || contacts.phone)} ${svgIcon("external", 11)}</button>`
                      : `<span style="color:var(--muted);">—</span>`}
                  </div>
                  <div class="hub-row">
                    <span style="display:inline-flex;align-items:center;gap:5px;">${svgIcon("zap", 12)} PIX</span>
                    ${curMember.pixKey
                      ? `<button type="button" class="btn btn-sm btn-ghost" style="padding:2px 6px;" id="mpCopyPix" title="Copiar PIX">${esc(curMember.pixKey)} ${svgIcon("copy", 11)}</button>`
                      : `<span style="color:var(--muted);">—</span>`}
                  </div>
                  <div class="hub-row">
                    <span style="display:inline-flex;align-items:center;gap:5px;">${svgIcon("link", 12)} GitHub</span>
                    ${curMember.github
                      ? `<button type="button" class="btn btn-sm btn-ghost" style="padding:2px 6px;" data-mp-open="${esc(/^https?:\/\//i.test(curMember.github) ? curMember.github : `https://github.com/${curMember.github.replace(/^@/, "")}`)}">${esc(curMember.github)} ${svgIcon("external", 11)}</button>`
                      : `<span style="color:var(--muted);">—</span>`}
                  </div>
                  <div class="hub-row">
                    <span style="display:inline-flex;align-items:center;gap:5px;">${svgIcon("globe", 12)} Site</span>
                    ${contacts.website
                      ? `<button type="button" class="btn btn-sm btn-ghost" style="padding:2px 6px;" data-mp-open="${esc(contacts.website)}">Abrir ${svgIcon("external", 11)}</button>`
                      : `<span style="color:var(--muted);">—</span>`}
                  </div>
                </div>
                ${socials.length ? `
                  <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;">
                    ${socials.map(s => `<button type="button" class="btn btn-sm" data-mp-open="${esc(s.url)}">${svgIcon("link", 12)} ${esc(s.label || s.type || "Rede")} ${svgIcon("external", 11)}</button>`).join("")}
                  </div>
                ` : ""}
              </div>

              <!-- Tarefas Atribuídas -->
              <div class="card" style="margin-bottom:0;">
                <h3 style="margin-bottom:8px;">
                  <span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("tasks", 14)} Tarefas Atribuídas (${assignedTasks.length})</span>
                  <button type="button" class="btn btn-sm btn-ghost" id="mpViewAllTasks">Ver todas ${svgIcon("external", 11)}</button>
                </h3>
                ${assignedTasks.length ? `
                  <div style="display:flex;flex-direction:column;gap:5px;max-height:165px;overflow-y:auto;">
                    ${assignedTasks.map(t => `
                      <button type="button" class="hub-row" data-mp-task="${esc(t.id)}" style="cursor:pointer;width:100%;text-align:left;color:var(--text);">
                        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:inline-flex;align-items:center;gap:5px;">
                          ${t.done ? svgIcon("check-circle", 12) : svgIcon("clock", 12)} <strong>${esc(t.id)}</strong> — ${esc(t.title)}
                        </span>
                        <span class="chip ${t.priority === "Crítica" ? "chip-danger" : t.priority === "Alta" ? "chip-warn" : "chip-blue"}">${esc(t.priority || "Média")}</span>
                      </button>
                    `).join("")}
                  </div>
                ` : `<div style="font-size:12px;color:var(--muted);">Nenhuma tarefa atribuída no projeto ativo.</div>`}
              </div>

              <!-- Tags Atribuídas -->
              <div class="card" style="margin-bottom:0;">
                <h3 style="margin-bottom:8px;justify-content:flex-start;">${svgIcon("tags", 14)} Tags Associadas (${assignedTags.length})</h3>
                ${assignedTags.length ? `
                  <div style="display:flex;flex-wrap:wrap;gap:6px;">
                    ${assignedTags.map(tg => `<button type="button" class="chip chip-purple" data-mp-tag="${esc(tg)}" style="cursor:pointer;">#${esc(tg)}</button>`).join("")}
                  </div>
                ` : `<div style="font-size:12px;color:var(--muted);">Nenhuma tag vinculada às tarefas deste membro.</div>`}
              </div>

              <!-- Atividades Recentes -->
              <div class="card" style="margin-bottom:0;">
                <h3 style="margin-bottom:8px;justify-content:flex-start;">${svgIcon("zap", 14)} Atividades Recentes (${memberActivities.length})</h3>
                ${memberActivities.length ? memberActivities.map(a => `
                  <div style="display:flex;justify-content:space-between;gap:8px;padding:6px 4px;border-bottom:1px solid var(--border);font-size:12px;">
                    <span>${esc(a.text)}</span>
                    <span class="mono" style="color:var(--muted);font-size:10.5px;">${esc(a.ts)}</span>
                  </div>
                `).join("") : `<div style="font-size:12px;color:var(--muted);">Sem atividades registradas recentemente.</div>`}
              </div>
            `}
          </div>
        `;

        // Bind profile action buttons
        bodyEl.querySelectorAll("[data-mact]").forEach(btn => {
          btn.onclick = (e) => {
            e.stopPropagation();
            handleMemberAction(btn.dataset.mact, curMember, ui);
          };
        });

        // Sub-tabs
        bodyEl.querySelectorAll("[data-ptab]").forEach(btn => {
          btn.onclick = () => {
            activeProfileTab = btn.dataset.ptab;
            renderProfileContent();
          };
        });

        bodyEl.querySelector("#mpClaim")?.addEventListener("click", () => {
          claimMemberForMe(curMember, curTeam, ui);
          closeFloatingWindow(winId);
        });
        bodyEl.querySelector("#mpKick")?.addEventListener("click", () => {
          deleteTeamMember(curMember, curTeam, ui);
          closeFloatingWindow(winId);
        });

        // Links & PIX
        bodyEl.querySelectorAll("[data-mp-open]").forEach(btn => {
          btn.onclick = () => openExternalUrl(btn.dataset.mpOpen);
        });
        bodyEl.querySelector("#mpCopyPix")?.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(curMember.pixKey || "");
            ui.toast("Chave PIX copiada!");
          } catch (_) {
            ui.toast("Copie a chave PIX manualmente.");
          }
        });

        // Assigned tasks & tags clicks
        bodyEl.querySelector("#mpViewAllTasks")?.addEventListener("click", () => {
          window.navigateTo?.("tasks", null, { ownerFilter: curMember.name });
        });
        bodyEl.querySelectorAll("[data-mp-task]").forEach(btn => {
          btn.onclick = () => {
            const task = (curProj.tasks || []).find(t => t.id === btn.dataset.mpTask);
            if (task) openTaskModal(task, ui);
          };
        });
        bodyEl.querySelectorAll("[data-mp-tag]").forEach(btn => {
          btn.onclick = () => {
            window.navigateTo?.("tags");
            ui.toast(`Visualizando tag #${btn.dataset.mpTag} em Tags.`);
          };
        });

        // Role & Granular Permissions controls (bounded)
        const roleSel = bodyEl.querySelector("#mpRoleSelect");
        if (roleSel && canEditTarget) {
          roleSel.onchange = () => {
            const nextRole = roleSel.value;
            if (getRoleLevel(nextRole) >= viewerLevel) {
              return ui.toast("Você não pode atribuir um cargo igual ou superior ao seu.");
            }
            curMember.role = nextRole;
            logTeamActivity(`alterou o cargo de ${curMember.name} para ${getRoleLabel(nextRole)}`);
            store.save(true);
            collab.broadcastTeamRoleAssign?.(curMember.id, nextRole);
            ui.toast(`Cargo de ${curMember.name} atualizado para ${getRoleLabel(nextRole)}.`);
            renderProfileContent();
          };
        }

        bodyEl.querySelectorAll("[data-mp-perm]").forEach(chk => {
          chk.onchange = () => {
            if (!canEditTarget) return;
            const pKey = chk.dataset.mpPerm;
            if (!getEffectiveMemberPerm(curTeam, { role: viewerRole }, pKey)) return;
            curMember.permOverrides = curMember.permOverrides || {};
            curMember.permOverrides[pKey] = chk.checked;
            store.save(true, true);
            collab.send?.({
              type: "team-role-assign",
              memberId: curMember.id,
              role: curMember.role,
              permOverrides: curMember.permOverrides
            });
            ui.toast(`Permissão atualizada para ${curMember.name}.`);
          };
        });
      };

      renderProfileContent();
    }
  });
}

// ==================== RICH TEXT STICKY EDITOR FLOATING WINDOW ====================
function openStickyRichEditor(node, team, ui) {
  const winId = `sticky-edit-${node.id}`;
  openFloatingWindow({
    id: winId,
    kind: "notes",
    title: `Editar Nota no Mural (${node.author || "Equipe"})`,
    subtitle: "Texto rico, checklists e @menções",
    icon: svgIcon("mindmap", 15),
    accent: node.color || "#fef08a",
    width: 560,
    height: 460,
    minWidth: 380,
    minHeight: 320,
    renderBody: (bodyEl) => {
      let draftHtml = node.html || node.text || "";

      bodyEl.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:10px;height:100%;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:6px;">
              ${STICKY_COLORS.map(c => `
                <button type="button" data-se-col="${c.bg}" title="${esc(c.name)}"
                  style="width:22px;height:22px;border-radius:50%;background:${c.bg};border:2px solid ${node.color === c.bg ? "var(--neon-cyan)" : "rgba(0,0,0,0.3)"};cursor:pointer;"></button>
              `).join("")}
            </div>
            <select id="seFont" style="width:165px;font-size:12px;">
              ${STICKY_FONTS.map(f => `<option value="${f.id}" ${node.font === f.id ? "selected" : ""}>${esc(f.label)}</option>`).join("")}
            </select>
          </div>

          <div id="seEditorMount" style="flex:1;min-height:220px;"></div>

          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="btn btn-sm btn-ghost" id="seCancel">Cancelar</button>
            <button type="button" class="btn btn-sm btn-neon" id="seSave">${svgIcon("save", 13)} Salvar Nota</button>
          </div>
        </div>
      `;

      const mountEl = bodyEl.querySelector("#seEditorMount");
      mountRichTextEditor(mountEl, {
        value: draftHtml,
        placeholder: "Escreva sua ideia, use formatação, checklists ou @menções...",
        minHeight: 200,
        collabId: `sticky-${node.id}`,
        enableMentions: true,
        onChange: (html) => {
          draftHtml = html;
        }
      });

      bodyEl.querySelectorAll("[data-se-col]").forEach(btn => {
        btn.onclick = () => {
          node.color = btn.dataset.seCol;
          bodyEl.querySelectorAll("[data-se-col]").forEach(b => {
            b.style.borderColor = b.dataset.seCol === node.color ? "var(--neon-cyan)" : "rgba(0,0,0,0.3)";
          });
          store.save(true);
        };
      });

      bodyEl.querySelector("#seFont").onchange = (e) => {
        node.font = e.target.value;
        store.save(true);
      };

      bodyEl.querySelector("#seCancel").onclick = () => closeFloatingWindow(winId);
      bodyEl.querySelector("#seSave").onclick = () => {
        node.html = draftHtml;
        node.text = draftHtml;
        logTeamActivity("editou uma nota rica no Mural da Equipe");
        store.save(true);
        closeFloatingWindow(winId);
        ui.toast("Nota do Mural atualizada!");
      };
    }
  });
}

// ==================== MAIN RENDER ENTRY ====================
export function renderTeam(root, ui) {
  lastTeamMount = { root, ui };
  const proj = store.getActiveProject();
  if (!proj) return;
  const team = ensureTeam(proj);

  if (!["members", "board", "roles"].includes(teamSubTab)) {
    teamSubTab = "members";
  }

  root.innerHTML = `
    <div class="toolbar">
      <div class="seg-control">
        <button type="button" class="seg-btn ${teamSubTab === "members" ? "active" : ""}" id="tsMembers" style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("users", 14)} Equipe &amp; Membros (${team.members.length})</button>
        <button type="button" class="seg-btn ${teamSubTab === "board" ? "active" : ""}" id="tsBoard" style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("mindmap", 14)} Mural &amp; Mind Map (${team.board.nodes.length})</button>
        <button type="button" class="seg-btn ${teamSubTab === "roles" ? "active" : ""}" id="tsRoles" style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("shield", 14)} Cargos &amp; Permissões</button>
      </div>
      <div class="toolbar-group" id="teamSubActions"></div>
    </div>
    <div id="teamBody"></div>
  `;

  root.querySelector("#tsMembers").onclick = () => { teamSubTab = "members"; renderTeam(root, ui); };
  root.querySelector("#tsBoard").onclick = () => { teamSubTab = "board"; renderTeam(root, ui); };
  root.querySelector("#tsRoles").onclick = () => { teamSubTab = "roles"; renderTeam(root, ui); };

  const body = root.querySelector("#teamBody");
  const acts = root.querySelector("#teamSubActions");

  if (teamSubTab === "members") {
    const viewerRole = getViewerRole(team);
    const canAdd = viewerRole === "admin" || viewerRole === "moderator";
    acts.innerHTML = `
      ${canAdd ? `<button type="button" class="btn btn-sm btn-neon" id="btnQuickAddMember">+ Adicionar Membro</button>` : ""}
    `;
    acts.querySelector("#btnQuickAddMember")?.addEventListener("click", () => {
      ui.promptModal("Adicionar Membro à Equipe", "Nome do membro", "Ex: Ana (Produção)", (name) => {
        if (!team.members.some(m => m.name.toLowerCase() === name.toLowerCase())) {
          team.members.push({
            id: name,
            name,
            role: "member",
            color: "#38bdf8",
            bio: "",
            avatar: "",
            socials: [],
            contacts: { phone: "", whatsapp: "", website: "" },
            pixKey: "",
            github: "",
            permOverrides: {}
          });
          logTeamActivity(`adicionou ${name} à equipe`);
          store.save(true);
          ui.toast(`Membro "${name}" adicionado!`);
        } else {
          ui.toast("Esse membro já existe na equipe.");
        }
      });
    });
    renderMembersTab(body, team, ui);
  } else if (teamSubTab === "roles") {
    renderRolesTab(body, team, ui);
  } else {
    acts.innerHTML = `
      <input type="search" id="boardSearchInp" placeholder="Buscar nota no Mural..." style="width:190px;padding:4px 9px;font-size:12px;" title="Digite e pressione Enter para centralizar na nota">
      <button type="button" class="btn btn-sm btn-neon" id="btnAddSticky">${svgIcon("plus", 13)} Nova Nota no Mural</button>
      <button type="button" class="btn btn-sm" id="btnAutoLayoutBoard" title="Alinhar todos os nós em grade limpa">${svgIcon("grid", 13)} Auto-Organizar</button>
      <button type="button" class="btn btn-sm" id="btnExportBoardSvg" title="Baixar Mural & Mind Map em formato SVG vetorial">${svgIcon("download", 13)} Exportar SVG</button>
      ${connectFromNodeId ? `<button type="button" class="btn btn-sm btn-danger" id="btnCancelConn">Cancelar Seta</button>` : ""}
    `;
    acts.querySelector("#btnAddSticky").onclick = () => {
      const idx = team.board.nodes.length;
      const newNode = {
        id: "SN" + Date.now().toString(36),
        x: Math.round((-boardCam.x + 80 + (idx * 44) % 360) / boardCam.scale),
        y: Math.round((-boardCam.y + 60 + (idx * 36) % 220) / boardCam.scale),
        w: 240,
        h: 250,
        color: STICKY_COLORS[idx % STICKY_COLORS.length].bg,
        font: "sans",
        opacity: 0.96,
        pinned: false,
        image: "",
        author: store.session.name,
        text: "<p>Nova ideia / nota...</p>",
        html: "<p>Nova ideia / nota...</p>"
      };
      team.board.nodes.push(newNode);
      logTeamActivity("adicionou uma nota no Mural da Equipe");
      store.save(true);
      openStickyRichEditor(newNode, team, ui);
    };
    acts.querySelector("#btnAutoLayoutBoard").onclick = () => {
      const nodes = team.board.nodes;
      if (!nodes.length) return ui.toast("Nenhuma nota no Mural para organizar.");
      const cols = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(nodes.length))));
      const gapX = 48;
      const gapY = 48;
      const colW = 260;
      const rowH = 260;
      nodes.forEach((n, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        n.x = 40 + col * (colW + gapX);
        n.y = 40 + row * (rowH + gapY);
      });
      boardCam = { x: 40, y: 30, scale: 1 };
      store.save(true);
      ui.toast(`Mural auto-organizado (${nodes.length} notas em ${cols} colunas)!`);
    };
    acts.querySelector("#btnExportBoardSvg").onclick = () => {
      const { nodes, edges } = team.board;
      if (!nodes.length) return ui.toast("Adicione notas ao Mural antes de exportar.");
      const pad = 60;
      const minX = Math.min(...nodes.map(n => n.x)) - pad;
      const minY = Math.min(...nodes.map(n => n.y)) - pad;
      const maxX = Math.max(...nodes.map(n => n.x + (n.w || 240))) + pad;
      const maxY = Math.max(...nodes.map(n => n.y + (n.h || 250))) + pad;
      const width = Math.max(600, Math.round(maxX - minX));
      const height = Math.max(400, Math.round(maxY - minY));

      const escXml = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      const edgeSvg = edges.map((ed, idx) => {
        const a = nodes.find(n => n.id === ed.from);
        const b = nodes.find(n => n.id === ed.to);
        if (!a || !b) return "";
        const x1 = a.x + (a.w || 240) / 2 - minX;
        const y1 = a.y + (a.h || 250) / 2 - minY;
        const x2 = b.x + (b.w || 240) / 2 - minX;
        const y2 = b.y + (b.h || 250) / 2 - minY;
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2 - 28;
        return `<path d="M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}" fill="none" stroke="#22c55e" stroke-width="3" stroke-linecap="round" marker-end="url(#expArrow)"/>`;
      }).join("\n");

      const nodeSvg = nodes.map(n => {
        const nx = n.x - minX;
        const ny = n.y - minY;
        const nw = n.w || 240;
        const nh = n.h || 250;
        const plain = String(n.html || n.text || "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n").replace(/<[^>]+>/g, "").trim();
        const words = plain.split(/\s+/);
        const lines = [];
        let cur = "";
        for (const w of words) {
          if ((cur + " " + w).trim().length > Math.floor((nw - 24) / 7.5)) {
            if (cur) lines.push(cur);
            cur = w;
          } else {
            cur = (cur + " " + w).trim();
          }
        }
        if (cur) lines.push(cur);
        const textLines = lines.slice(0, 9).map((ln, i) =>
          `<text x="${nx + 12}" y="${ny + 46 + i * 18}" font-family="Inter, Arial, sans-serif" font-size="13" fill="#111827">${escXml(ln)}</text>`
        ).join("");
        return `
          <g>
            <rect x="${nx}" y="${ny}" width="${nw}" height="${nh}" rx="10" fill="${escXml(n.color || "#fef08a")}" opacity="${n.opacity ?? 0.96}" stroke="rgba(0,0,0,0.22)" stroke-width="1.5"/>
            <line x1="${nx + 8}" y1="${ny + 26}" x2="${nx + nw - 8}" y2="${ny + 26}" stroke="rgba(0,0,0,0.16)" stroke-width="1"/>
            <text x="${nx + 12}" y="${ny + 18}" font-family="Inter, Arial, sans-serif" font-size="11" font-weight="700" fill="#111827">${escXml(n.author || "Equipe")}</text>
            ${textLines}
          </g>
        `;
      }).join("\n");

      const svgDoc = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <marker id="expArrow" markerWidth="11" markerHeight="8" refX="9" refY="4" orient="auto">
      <polygon points="0 0, 11 4, 0 8" fill="#22c55e"/>
    </marker>
  </defs>
  <rect width="100%" height="100%" fill="#0b0f19"/>
  ${edgeSvg}
  ${nodeSvg}
</svg>`;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([svgDoc], { type: "image/svg+xml;charset=utf-8" }));
      a.download = `stageos-mural-${new Date().toISOString().slice(0, 10)}.svg`;
      a.click();
      ui.toast("Mural exportado em SVG vetorial!");
    };
    const cancelBtn = acts.querySelector("#btnCancelConn");
    if (cancelBtn) cancelBtn.onclick = () => { connectFromNodeId = null; renderTeam(root, ui); };
    renderTeamBoard(body, team, ui, acts.querySelector("#boardSearchInp"));
  }
}

// ==================== TAB 1: EQUIPE & MEMBROS ====================
function renderMembersTab(container, team, ui) {
  const proj = store.getActiveProject();
  const onlineCount = 1 + collab.peers.size;

  const sortedMembers = [...team.members].sort((a, b) => {
    const aOn = isLocalMember(a) || Boolean(getOnlinePeerForMember(a)) ? 1 : 0;
    const bOn = isLocalMember(b) || Boolean(getOnlinePeerForMember(b)) ? 1 : 0;
    if (bOn !== aOn) return bOn - aOn;
    return getRoleLevel(b.role) - getRoleLevel(a.role) || (a.name || "").localeCompare(b.name || "");
  });

  const allTasks = proj?.tasks || [];
  const totalTasks = allTasks.length;
  const doneTasks = allTasks.filter(t => t.done || t.status === "done").length;
  const readinessPct = totalTasks ? Math.round((doneTasks / totalTasks) * 100) : 100;
  const critPending = allTasks.filter(t => !t.done && t.status !== "done" && t.priority === "Crítica").length;

  let countdownLabel = "Sem data";
  let countdownCls = "";
  if (proj?.date) {
    const evDate = parseLocalDate(proj.date);
    if (evDate) {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const diffDays = Math.round((evDate.getTime() - today.getTime()) / 86400000);
      if (diffDays > 0) { countdownLabel = `D-${diffDays}`; countdownCls = diffDays <= 7 ? "chip-warn" : "chip-cyan"; }
      else if (diffDays === 0) { countdownLabel = "D-0 • É HOJE!"; countdownCls = "chip-danger"; }
      else { countdownLabel = `D+${Math.abs(diffDays)}`; countdownCls = ""; }
    }
  }

  container.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:16px;">
      <!-- Event Countdown & Team Readiness Banner -->
      <div class="card" id="teamCountdownBanner" style="margin-bottom:0;display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;padding:13px 16px;background:linear-gradient(135deg, rgba(0,240,181,0.08), rgba(168,85,247,0.07));">
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
          <span class="countdown-pill chip ${countdownCls}" style="font-size:14px;font-weight:800;padding:5px 12px;">${svgIcon("clock", 14)} ${esc(countdownLabel)}</span>
          <div>
            <div style="font-weight:700;font-size:14px;">${esc(proj?.name || "Projeto Ativo")} ${proj?.date ? `<span class="mono" style="font-size:11.5px;color:var(--muted);font-weight:400;">• ${esc(proj.date)}</span>` : ""}</div>
            <div style="font-size:11.5px;color:var(--muted);">Prontidão da equipe: <strong style="color:var(--neon-cyan);">${readinessPct}%</strong> (${doneTasks}/${totalTasks} tarefas) • ${onlineCount} membro(s) online${critPending ? ` • <span style="color:var(--danger);">${critPending} crítica(s) pendente(s)</span>` : ""}</div>
          </div>
        </div>
        <div style="min-width:160px;flex:0 1 220px;">
          <div style="height:8px;border-radius:999px;background:rgba(255,255,255,0.1);overflow:hidden;">
            <div style="height:100%;width:${readinessPct}%;background:linear-gradient(90deg, var(--neon-cyan), var(--neon-purple));"></div>
          </div>
        </div>
      </div>

      <div class="card" style="margin-bottom:0;">
        <h3>
          <span style="display:inline-flex;align-items:center;gap:7px;">${svgIcon("users", 15)} Membros da Equipe (${sortedMembers.length})</span>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="chip chip-cyan" id="teamOnSiteCount">${svgIcon("map-pin", 11)} No Local: ${sortedMembers.filter(m => m.presence === "No Local").length}/${sortedMembers.length}</span>
            <span class="chip chip-cyan"><span style="width:7px;height:7px;border-radius:50%;background:#22c55e;display:inline-block;"></span> ${onlineCount} online</span>
          </div>
        </h3>
        <div style="display:grid;grid-template-columns:repeat(auto-fill, minmax(310px, 1fr));gap:12px;">
          ${sortedMembers.map(m => {
            const online = getOnlinePeerForMember(m);
            const isMe = isLocalMember(m);
            const isOnline = isMe || Boolean(online);
            const statusText = isMe
              ? `Você • Online (${collab.lastLocalFocus?.module || "equipe"})`
              : online
                ? `Online • ${online.peer?.module || "navegando"}`
                : "Offline";
            const memberTasks = getMemberAssignedTasks(proj, m.name);
            const taskCount = memberTasks.length;
            const totalTimeSec = memberTasks.reduce((acc, t) => acc + (Number(t.timeSpentSec) || 0), 0);
            const timeHours = Math.floor(totalTimeSec / 3600);
            const timeMins = Math.floor((totalTimeSec % 3600) / 60);
            const timeWorkedLabel = `${timeHours}h ${String(timeMins).padStart(2, "0")}m`;
            const doneCount = memberTasks.filter(t => t.done || t.status === "done").length;
            const pendingTasks = memberTasks.filter(t => !t.done && t.status !== "done");
            const pendingCount = pendingTasks.length;
            const critCount = pendingTasks.filter(t => t.priority === "Crítica").length;
            const normalPendCount = Math.max(0, pendingCount - critCount);
            const isOverloaded = pendingCount >= 6;
            const donePct = taskCount ? Math.round((doneCount / taskCount) * 100) : 0;
            const normPct = taskCount ? Math.round((normalPendCount / taskCount) * 100) : 0;
            const critPct = taskCount ? Math.max(0, 100 - donePct - normPct) : 0;
            const plainBio = String(m.bio || "").replace(/<[^>]+>/g, " ").trim();
            const bioSnippet = plainBio
              ? (plainBio.length > 92 ? plainBio.slice(0, 92) + "…" : plainBio)
              : "Clique na foto para ver perfil completo, contatos e tarefas.";

            return `
              <div class="member-card" data-member-card="${esc(m.id)}"
                   style="display:flex;flex-direction:column;gap:10px;padding:13px;border:1px solid ${isOverloaded ? "rgba(251,113,133,0.55)" : "var(--border)"};border-radius:12px;background:rgba(255,255,255,0.025);transition:border-color 0.16s, transform 0.16s;">
                <div style="display:flex;align-items:flex-start;gap:11px;">
                  <button type="button" data-open-profile="${esc(m.id)}" title="Abrir perfil completo de ${esc(m.name)}"
                          style="background:none;border:none;padding:0;cursor:pointer;position:relative;flex-shrink:0;">
                    ${renderAvatarHtml(m, 48)}
                    <span style="position:absolute;right:0;bottom:0;width:12px;height:12px;border-radius:50%;background:${isOnline ? "#22c55e" : "#64748b"};border:2px solid var(--bg-2);"></span>
                  </button>
                  <div style="flex:1;min-width:0;">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <button type="button" data-open-profile="${esc(m.id)}"
                              style="background:none;border:none;padding:0;color:var(--text);font-weight:700;font-size:14px;cursor:pointer;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                        ${esc(m.name)}
                      </button>
                      <span class="role-badge ${esc(m.role || "member")}" style="font-size:10px;padding:1px 7px;${getRoleBadgeStyle(m.role)}">${esc(ROLE_OPTIONS.find(r => r.id === (m.role || "member"))?.short || "Membro")}</span>
                      <button type="button" class="chip ${(PRESENCE_STATES.find(ps => ps.id === (m.presence || "Confirmado")) || PRESENCE_STATES[0]).cls}" data-presence-cycle="${esc(m.id)}" title="Clique para alternar check-in de presença (Dia do Evento)" style="cursor:pointer;font-size:9.5px;padding:1px 6px;">${esc(m.presence || "Confirmado")}</button>
                      ${(!m.claimed && !m.userId) ? `<button type="button" class="btn btn-sm btn-ghost" data-claim-profile="${esc(m.id)}" title="Vincular este perfil à sua conta" style="padding:1px 6px;font-size:10px;">${svgIcon("user", 10)} Vincular</button>` : ""}
                      ${canKickMember(m, team) ? `<button type="button" class="btn btn-sm btn-danger" data-kick-member="${esc(m.id)}" title="Remover ${esc(m.name)} da equipe" style="padding:1px 5px;font-size:10px;">${svgIcon("trash", 10)}</button>` : ""}
                      ${isOverloaded ? `<span class="chip chip-danger" style="font-size:9.5px;padding:1px 6px;" title="${pendingCount} tarefas pendentes">${svgIcon("alert", 10)} Sobrecarga (${pendingCount})</span>` : ""}
                    </div>
                    <div style="font-size:11px;color:${isOnline ? "var(--neon-cyan)" : "var(--muted)"};margin-top:2px;">
                      ${esc(statusText)} • ${taskCount} tarefa(s)
                    </div>
                    <div style="font-size:12px;color:var(--muted);margin-top:5px;line-height:1.4;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">
                      ${esc(bioSnippet)}
                    </div>
                  </div>
                </div>
                <!-- Workload Bar + Hours Worked -->
                <div class="workload-wrap" style="display:flex;flex-direction:column;gap:4px;">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:10.5px;color:var(--muted);">
                    <span>Carga: <strong>${pendingCount}</strong> pend.${critCount ? ` (<span style="color:var(--danger);">${critCount} crít.</span>)` : ""} • <span style="color:var(--pos);">${doneCount} concl.</span></span>
                    <span class="mono" style="display:inline-flex;align-items:center;gap:6px;">
                      <span title="Horas registradas nas tarefas deste membro" style="display:inline-flex;align-items:center;gap:3px;color:var(--neon-cyan);">${svgIcon("clock", 10)} ${timeWorkedLabel}</span>
                      <span>${donePct}%</span>
                    </span>
                  </div>
                  <div class="workload-bar" style="display:flex;height:6px;border-radius:999px;overflow:hidden;background:rgba(255,255,255,0.08);">
                    ${donePct > 0 ? `<div style="width:${donePct}%;background:var(--pos);" title="Concluídas: ${doneCount}"></div>` : ""}
                    ${normPct > 0 ? `<div style="width:${normPct}%;background:var(--neon-blue);" title="Pendentes: ${normalPendCount}"></div>` : ""}
                    ${critPct > 0 ? `<div style="width:${critPct}%;background:var(--danger);" title="Críticas: ${critCount}"></div>` : ""}
                  </div>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:8px;border-top:1px solid var(--border);">
                  ${buildMemberActionButtonsHtml(m)}
                  <button type="button" class="btn btn-sm btn-ghost" style="padding:4px 8px;font-size:11px;" data-open-profile="${esc(m.id)}">Perfil ↗</button>
                </div>
              </div>
            `;
          }).join("")}
        </div>
      </div>

      <div class="card" style="margin-bottom:0;">
        <h3 style="justify-content:flex-start;">${svgIcon("zap", 15)} Últimas Atividades da Equipe</h3>
        ${team.activities.length ? team.activities.slice(0, 14).map(a => `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;border-bottom:1px solid var(--border);font-size:12.5px;">
            <div>
              <strong style="color:${esc(a.color || "var(--neon-cyan)")};">${esc(a.user)}</strong>
              <span style="margin-left:5px;">${esc(a.text)}</span>
            </div>
            <span class="mono" style="font-size:10.5px;color:var(--muted);">${esc(a.ts)}</span>
          </div>
        `).join("") : `<div style="color:var(--muted);font-size:13px;">Nenhuma atividade registrada ainda.</div>`}
      </div>
    </div>
  `;

  container.querySelectorAll("[data-presence-cycle]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const m = team.members.find(x => x.id === btn.dataset.presenceCycle || x.name === btn.dataset.presenceCycle);
      if (!m) return;
      const curIdx = PRESENCE_STATES.findIndex(ps => ps.id === (m.presence || "Confirmado"));
      m.presence = PRESENCE_STATES[(curIdx + 1) % PRESENCE_STATES.length].id;
      logTeamActivity(`marcou presença de ${m.name} como "${m.presence}"`);
      store.save(true);
      ui.toast(`Presença de ${m.name}: ${m.presence}`);
    };
  });

  container.querySelectorAll("[data-open-profile]").forEach(el => {
    el.onclick = () => {
      const m = team.members.find(x => x.id === el.dataset.openProfile || x.name === el.dataset.openProfile);
      if (m) openMemberProfileWindow(m, team, ui);
    };
  });

  container.querySelectorAll("[data-kick-member]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const m = team.members.find(x => x.id === btn.dataset.kickMember);
      if (m) deleteTeamMember(m, team, ui);
    };
  });

  container.querySelectorAll("[data-claim-profile]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const m = team.members.find(x => x.id === btn.dataset.claimProfile);
      if (m) claimMemberForMe(m, team, ui);
    };
  });

  container.querySelectorAll("[data-mact]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const m = team.members.find(x => x.id === btn.dataset.mid || x.name === btn.dataset.mid);
      handleMemberAction(btn.dataset.mact, m, ui);
    };
  });
}

// ==================== TAB 2: MURAL & MIND MAP (RICH TEXT) ====================
function renderTeamBoard(container, team, ui, searchInputEl = null) {
  const { nodes, edges } = team.board;
  nodes.forEach(n => {
    if (!n.w) n.w = 240;
    if (!n.h) n.h = 250;
  });

  const rectEdgePoint = (node, tx, ty, inset = 0) => {
    const cx = node.x + node.w / 2;
    const cy = node.y + node.h / 2;
    const dx = tx - cx;
    const dy = ty - cy;
    if (dx === 0 && dy === 0) return { x: cx, y: cy };
    const hw = Math.max(10, node.w / 2 - inset);
    const hh = Math.max(10, node.h / 2 - inset);
    const t = Math.min(Math.abs(hw / (dx || 1e-6)), Math.abs(hh / (dy || 1e-6)));
    return { x: cx + dx * t, y: cy + dy * t };
  };

  const buildEdgesSvg = () => {
    const defs = [];
    const paths = [];
    const OFF = 3000;
    edges.forEach((ed, idx) => {
      const a = nodes.find(n => n.id === ed.from);
      const b = nodes.find(n => n.id === ed.to);
      if (!a || !b) return;
      const acx = a.x + a.w / 2, acy = a.y + a.h / 2;
      const bcx = b.x + b.w / 2, bcy = b.y + b.h / 2;
      const p1 = rectEdgePoint(a, bcx, bcy, 0);
      const p2 = rectEdgePoint(b, acx, acy, 6);
      const x1 = p1.x + OFF, y1 = p1.y + OFF;
      const x2 = p2.x + OFF, y2 = p2.y + OFF;
      const dx = x2 - x1, dy = y2 - y1;
      const dist = Math.hypot(dx, dy) || 1;
      const bend = Math.min(90, dist * 0.28);
      const nx = -dy / dist, ny = dx / dist;
      const cx1 = x1 + dx * 0.33 + nx * bend * 0.55;
      const cy1 = y1 + dy * 0.33 + ny * bend * 0.55;
      const cx2 = x1 + dx * 0.67 + nx * bend * 0.55;
      const cy2 = y1 + dy * 0.67 + ny * bend * 0.55;
      const gid = `rgGrad-${idx}`;
      defs.push(`
        <linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">
          <stop offset="0%" stop-color="#ef4444"/>
          <stop offset="55%" stop-color="#f59e0b"/>
          <stop offset="100%" stop-color="#22c55e"/>
        </linearGradient>
      `);
      paths.push(`<path d="M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}" fill="none" stroke="url(#${gid})" stroke-width="3" stroke-linecap="round" marker-end="url(#arrowHeadGreen)"/>`);
    });

    return `
      <defs>
        <marker id="arrowHeadGreen" markerWidth="11" markerHeight="8" refX="9" refY="4" orient="auto">
          <polygon points="0 0, 11 4, 0 8" fill="#22c55e" stroke="#05080d" stroke-width="0.6"/>
        </marker>
        ${defs.join("")}
      </defs>
      ${paths.join("")}
    `;
  };

  container.innerHTML = `
    <div class="board-viewport" id="boardViewport">
      <div class="board-hint">Arraste o fundo p/ mover • Scroll p/ zoom • Duplo clique na nota p/ texto rico • Teclas + / - / 0</div>

      <div class="board-world" id="boardWorld" style="transform:translate(${boardCam.x}px,${boardCam.y}px) scale(${boardCam.scale});">
        ${nodes.map(n => {
          const fontObj = STICKY_FONTS.find(f => f.id === n.font) || STICKY_FONTS[0];
          const rendered = renderRichHtml(n.html || n.text || "");
          return `
            <div class="sticky-note ${connectFromNodeId === n.id ? "connecting" : ""}" data-snid="${esc(n.id)}"
                 style="left:${n.x}px;top:${n.y}px;width:${n.w}px;height:${n.h}px;background:${n.color};opacity:${n.opacity ?? 0.96};font-family:${fontObj.css};">
              <div class="sticky-head" data-sndrag="${esc(n.id)}" style="cursor:${n.pinned ? "default" : "grab"};user-select:none;">
                <span style="display:inline-flex;align-items:center;gap:4px;pointer-events:none;">${n.pinned ? svgIcon("pin", 11) : svgIcon("notes", 11)} ${esc(n.author || "Equipe")}</span>
                <div style="display:flex;gap:3px;">
                  <button type="button" class="sticky-btn" style="cursor:pointer;" data-snedit="${esc(n.id)}" title="Editar com Texto Rico, Checklists e @Menções">${svgIcon("edit", 11)}</button>
                  <button type="button" class="sticky-btn" style="cursor:pointer;" data-snconn="${esc(n.id)}" title="Conectar seta (Vermelho → Verde)">${svgIcon("arrow-right", 11)}</button>
                  <button type="button" class="sticky-btn" style="cursor:pointer;" data-snpin="${esc(n.id)}" title="${n.pinned ? "Desafixar" : "Fixar posição"}">${svgIcon(n.pinned ? "lock" : "pin", 11)}</button>
                  <button type="button" class="sticky-btn" style="cursor:pointer;" data-sndel="${esc(n.id)}" title="Excluir nota">${svgIcon("close", 11)}</button>
                </div>
              </div>
              ${n.image ? `<img class="sticky-img" src="${esc(n.image)}" alt="Anexo">` : ""}
              <div class="sticky-body sticky-rich-view" data-snview="${esc(n.id)}" style="cursor:text;user-select:text;" title="Duplo clique para editar em Texto Rico">${rendered || `<span style="opacity:0.6;">Duplo clique para editar...</span>`}</div>
              <div class="sticky-tools">
                <button type="button" class="sticky-btn" data-snedit="${esc(n.id)}" title="Editor Texto Rico" style="cursor:pointer;display:inline-flex;align-items:center;gap:3px;">${svgIcon("edit", 10)} Editar</button>
                <button type="button" class="sticky-btn" style="cursor:pointer;" data-sncol="${esc(n.id)}" title="Trocar cor">${svgIcon("palette", 11)}</button>
                <button type="button" class="sticky-btn" style="cursor:pointer;" data-snfont="${esc(n.id)}" title="Trocar fonte">Aa</button>
                <button type="button" class="sticky-btn" style="cursor:pointer;" data-snimg="${esc(n.id)}" title="Adicionar/remover imagem">${svgIcon("folder", 11)}</button>
                <input type="range" min="0.45" max="1" step="0.05" value="${n.opacity ?? 0.96}" data-snop="${esc(n.id)}" style="width:48px;cursor:pointer;" title="Transparência">
              </div>
              <div class="sticky-resize-handle" data-snresize="${esc(n.id)}" style="cursor:nwse-resize;user-select:none;" title="Arraste para redimensionar">◢</div>
            </div>
          `;
        }).join("")}

        <svg class="board-svg-layer" id="boardSvgLayer">${buildEdgesSvg()}</svg>
      </div>

      ${!nodes.length ? `<div style="position:absolute;inset:0;display:grid;place-items:center;color:var(--muted);pointer-events:none;">Clique em "+ Nova Nota no Mural" para criar post-its com texto rico e conectá-los com setas.</div>` : ""}

      <div class="board-controls glass-strong">
        <button type="button" class="btn btn-sm" id="bcZoomOut" title="Diminuir Zoom (-)">−</button>
        <span class="mono" style="font-size:11.5px;min-width:44px;text-align:center;" id="bcZoomLbl">${Math.round(boardCam.scale * 100)}%</span>
        <button type="button" class="btn btn-sm" id="bcZoomIn" title="Aumentar Zoom (+)">+</button>
        <button type="button" class="btn btn-sm btn-neon" id="bcCenter" title="Centralizar Mural (0 ou Botão Direito)">⌖ Centralizar</button>
      </div>
    </div>
  `;

  const vp = container.querySelector("#boardViewport");
  const world = container.querySelector("#boardWorld");
  const svgLayer = container.querySelector("#boardSvgLayer");
  const zoomLbl = container.querySelector("#bcZoomLbl");

  const applyCam = () => {
    world.style.transform = `translate(${boardCam.x}px, ${boardCam.y}px) scale(${boardCam.scale})`;
    zoomLbl.textContent = `${Math.round(boardCam.scale * 100)}%`;
  };

  const centerBoard = () => {
    if (!nodes.length) {
      boardCam = { x: 60, y: 40, scale: 1 };
    } else {
      const minX = Math.min(...nodes.map(n => n.x));
      const minY = Math.min(...nodes.map(n => n.y));
      const maxX = Math.max(...nodes.map(n => n.x + n.w));
      const maxY = Math.max(...nodes.map(n => n.y + n.h));
      const rect = vp.getBoundingClientRect();
      boardCam.scale = 1;
      boardCam.x = Math.round(rect.width / 2 - (minX + maxX) / 2);
      boardCam.y = Math.round(rect.height / 2 - (minY + maxY) / 2);
    }
    applyCam();
    ui.toast("Mural centralizado!");
  };

  const setZoom = (nextScale, pivotX = null, pivotY = null) => {
    const clamped = Math.max(0.35, Math.min(2.2, Number(nextScale.toFixed(2))));
    const rect = vp.getBoundingClientRect();
    const px = pivotX ?? rect.width / 2;
    const py = pivotY ?? rect.height / 2;
    const wx = (px - boardCam.x) / boardCam.scale;
    const wy = (py - boardCam.y) / boardCam.scale;
    boardCam.scale = clamped;
    boardCam.x = Math.round(px - wx * clamped);
    boardCam.y = Math.round(py - wy * clamped);
    applyCam();
  };

  vp.onmousedown = (e) => {
    if (e.button !== 0 || e.target.closest(".sticky-note") || e.target.closest(".board-controls")) return;
    vp.classList.add("panning");
    const sx = e.clientX - boardCam.x, sy = e.clientY - boardCam.y;
    const dragCtrl = new AbortController();
    moduleLifecycle.signal.addEventListener("abort", () => dragCtrl.abort(), { once: true });
    const onMove = (ev) => { boardCam.x = ev.clientX - sx; boardCam.y = ev.clientY - sy; applyCam(); };
    const onUp = () => { vp.classList.remove("panning"); dragCtrl.abort(); };
    document.addEventListener("mousemove", onMove, { signal: dragCtrl.signal });
    document.addEventListener("mouseup", onUp, { signal: dragCtrl.signal });
  };

  vp.addEventListener("wheel", (e) => {
    e.preventDefault();
    const rect = vp.getBoundingClientRect();
    setZoom(boardCam.scale * (e.deltaY < 0 ? 1.1 : 0.9), e.clientX - rect.left, e.clientY - rect.top);
  }, { passive: false });

  vp.oncontextmenu = (e) => {
    if (e.target.closest(".sticky-body, input, textarea")) return;
    e.preventDefault();
    centerBoard();
  };

  container.querySelector("#bcZoomIn").onclick = () => setZoom(boardCam.scale + 0.15);
  container.querySelector("#bcZoomOut").onclick = () => setZoom(boardCam.scale - 0.15);
  container.querySelector("#bcCenter").onclick = centerBoard;

  const onKey = (e) => {
    if (!document.body.contains(vp)) return;
    const ae = document.activeElement;
    if (ae && (["INPUT", "TEXTAREA", "SELECT"].includes(ae.tagName) || ae.isContentEditable)) return;
    if (e.key === "+" || e.key === "=") setZoom(boardCam.scale + 0.15);
    else if (e.key === "-") setZoom(boardCam.scale - 0.15);
    else if (e.key === "0") centerBoard();
  };
  moduleLifecycle.on(window, "keydown", onKey);

  // Interactive checklist checkboxes inside sticky rich-text views
  container.querySelectorAll(".sticky-rich-view").forEach(viewEl => {
    const nid = viewEl.dataset.snview;
    viewEl.ondblclick = (e) => {
      if (e.target.closest("input[type='checkbox'], a, .rt-mention")) return;
      const n = nodes.find(x => x.id === nid);
      if (n) openStickyRichEditor(n, team, ui);
    };
    viewEl.addEventListener("change", (e) => {
      const chk = e.target.closest("input[type='checkbox']");
      if (!chk) return;
      const item = chk.closest(".rt-check-item");
      if (item) item.classList.toggle("checked", chk.checked);
      if (chk.checked) chk.setAttribute("checked", "checked");
      else chk.removeAttribute("checked");
      const n = nodes.find(x => x.id === nid);
      if (n) {
        n.html = viewEl.innerHTML;
        n.text = viewEl.innerHTML;
        store.save(true, true);
      }
    });
  });

  container.querySelectorAll("[data-snedit]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const n = nodes.find(x => x.id === btn.dataset.snedit);
      if (n) openStickyRichEditor(n, team, ui);
    };
  });

  // Search & Center camera on matching sticky note
  if (searchInputEl) {
    const focusMatchingNode = (query) => {
      const q = String(query || "").trim().toLowerCase();
      if (!q) return;
      const match = nodes.find(n => {
        const plain = String(n.html || n.text || "").replace(/<[^>]+>/g, " ").toLowerCase();
        return plain.includes(q) || String(n.author || "").toLowerCase().includes(q);
      });
      if (!match) {
        ui.toast(`Nenhuma nota encontrada para "${query}".`);
        return;
      }
      const rect = vp.getBoundingClientRect();
      const cx = match.x + (match.w || 240) / 2;
      const cy = match.y + (match.h || 250) / 2;
      boardCam.x = Math.round(rect.width / 2 - cx * boardCam.scale);
      boardCam.y = Math.round(rect.height / 2 - cy * boardCam.scale);
      applyCam();
      const cardEl = container.querySelector(`.sticky-note[data-snid="${CSS.escape(match.id)}"]`);
      if (cardEl) {
        cardEl.classList.add("collab-ping");
        setTimeout(() => cardEl.classList.remove("collab-ping"), 1600);
      }
    };
    searchInputEl.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        focusMatchingNode(searchInputEl.value);
      }
    };
  }

  // Prevent viewport panning when interacting with any sticky note
  container.querySelectorAll(".sticky-note").forEach(cardEl => {
    cardEl.addEventListener("mousedown", (e) => {
      e.stopPropagation();
    });
  });

  container.querySelectorAll("[data-sndrag]").forEach(head => {
    head.onmousedown = (e) => {
      if (e.button !== 0 || e.target.closest("button")) return;
      e.preventDefault();
      e.stopPropagation();
      const node = nodes.find(x => x.id === head.dataset.sndrag);
      if (!node || node.pinned) return;
      const card = head.closest(".sticky-note");
      const startX = e.clientX, startY = e.clientY;
      const origX = node.x, origY = node.y;
      head.style.cursor = "grabbing";
      const onMove = (ev) => {
        const dx = (ev.clientX - startX) / boardCam.scale;
        const dy = (ev.clientY - startY) / boardCam.scale;
        node.x = Math.round(origX + dx);
        node.y = Math.round(origY + dy);
        card.style.left = `${node.x}px`;
        card.style.top = `${node.y}px`;
        svgLayer.innerHTML = buildEdgesSvg();
      };
      const onUp = () => {
        head.style.cursor = "grab";
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        store.save(true, true);
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    };
  });

  container.querySelectorAll("[data-snresize]").forEach(handle => {
    handle.onmousedown = (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const node = nodes.find(x => x.id === handle.dataset.snresize);
      if (!node) return;
      const card = handle.closest(".sticky-note");
      const startX = e.clientX, startY = e.clientY;
      const origW = node.w, origH = node.h;
      const onMove = (ev) => {
        const dx = (ev.clientX - startX) / boardCam.scale;
        const dy = (ev.clientY - startY) / boardCam.scale;
        node.w = Math.max(180, Math.min(520, Math.round(origW + dx)));
        node.h = Math.max(160, Math.min(640, Math.round(origH + dy)));
        card.style.width = `${node.w}px`;
        card.style.height = `${node.h}px`;
        svgLayer.innerHTML = buildEdgesSvg();
      };
      const onUp = () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        store.save(true, true);
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    };
  });

  container.querySelectorAll("[data-snconn]").forEach(btn => {
    btn.onclick = () => {
      const nid = btn.dataset.snconn;
      if (!connectFromNodeId) {
        connectFromNodeId = nid;
        ui.toast("Clique no botão ➔ de outra nota para conectar (Vermelho → Verde).");
        renderTeamBoard(container, team, ui);
      } else if (connectFromNodeId === nid) {
        connectFromNodeId = null;
        renderTeamBoard(container, team, ui);
      } else {
        const exists = edges.findIndex(e => e.from === connectFromNodeId && e.to === nid);
        if (exists >= 0) edges.splice(exists, 1);
        else edges.push({ from: connectFromNodeId, to: nid });
        connectFromNodeId = null;
        store.save(true);
      }
    };
  });

  container.querySelectorAll("[data-snpin]").forEach(btn => {
    btn.onclick = () => { const n = nodes.find(x => x.id === btn.dataset.snpin); if (n) { n.pinned = !n.pinned; store.save(true); } };
  });
  container.querySelectorAll("[data-sndel]").forEach(btn => {
    btn.onclick = () => {
      const id = btn.dataset.sndel;
      const target = nodes.find(x => x.id === id);
      ui.confirmModal("Excluir Nota?", "Mover esta nota do Mural para a Lixeira?", () => {
        if (target && typeof store.moveToTrash === "function") {
          store.moveToTrash("sticky", target, `Nota de ${target.author || "Equipe"}`);
        }
        team.board.nodes = nodes.filter(x => x.id !== id);
        team.board.edges = edges.filter(e => e.from !== id && e.to !== id);
        store.save(true);
        ui.toastUndo ? ui.toastUndo("Nota movida para a Lixeira.") : ui.toast("Nota excluída.");
      });
    };
  });
  container.querySelectorAll("[data-sncol]").forEach(btn => {
    btn.onclick = () => {
      const n = nodes.find(x => x.id === btn.dataset.sncol);
      if (!n) return;
      const idx = STICKY_COLORS.findIndex(c => c.bg === n.color);
      n.color = STICKY_COLORS[(idx + 1) % STICKY_COLORS.length].bg;
      store.save(true);
    };
  });
  container.querySelectorAll("[data-snfont]").forEach(btn => {
    btn.onclick = () => {
      const n = nodes.find(x => x.id === btn.dataset.snfont);
      if (!n) return;
      const idx = STICKY_FONTS.findIndex(f => f.id === n.font);
      n.font = STICKY_FONTS[(idx + 1) % STICKY_FONTS.length].id;
      store.save(true);
    };
  });
  container.querySelectorAll("[data-snop]").forEach(rng => {
    rng.oninput = (e) => {
      const n = nodes.find(x => x.id === rng.dataset.snop);
      if (!n) return;
      n.opacity = parseFloat(e.target.value);
      rng.closest(".sticky-note").style.opacity = String(n.opacity);
      store.save(true, true);
    };
  });
  container.querySelectorAll("[data-snimg]").forEach(btn => {
    btn.onclick = () => {
      const n = nodes.find(x => x.id === btn.dataset.snimg);
      if (!n) return;
      ui.promptModal("Imagem na Nota", "Cole a URL da imagem (ou digite 'remover' para limpar)", "https://...", (url) => {
        n.image = url.toLowerCase() === "remover" ? "" : url;
        store.save(true);
      });
    };
  });
}

// ==================== TAB 3: CARGOS & PERMISSÕES ====================
function renderRolesTab(container, team, ui) {
  const viewerRole = getViewerRole(team);
  const viewerLevel = getRoleLevel(viewerRole);
  const isAdmin = viewerRole === "admin";
  const canManageAny = viewerRole === "admin" || viewerRole === "moderator";

  container.innerHTML = `
    <div class="roles-tab">
      <div class="card">
        <h3 style="justify-content:flex-start;">${svgIcon("shield", 15)} Matriz de Permissões por Cargo</h3>
        <div class="table-wrap" style="border:none;">
          <table class="perm-table">
            <thead>
              <tr><th>Permissão</th><th>Admin</th><th>Moderador</th><th>Membro</th><th>Visualizador</th></tr>
            </thead>
            <tbody>
              ${ALL_PERMS.map(([pKey, pLabel]) => `
                <tr>
                  <td>${esc(pLabel)}</td>
                  ${ROLE_OPTIONS.map(r => `
                    <td>
                      <input type="checkbox" class="perm-chk" data-role="${r.id}" data-perm="${pKey}"
                             ${team.roles[r.id]?.[pKey] ? "checked" : ""} ${!isAdmin ? "disabled" : ""}>
                    </td>
                  `).join("")}
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <h3>
          <span style="display:inline-flex;align-items:center;gap:6px;">${svgIcon("users", 15)} Membros &amp; Cargos (${team.members.length})</span>
          ${canManageAny ? `<button type="button" class="btn btn-sm btn-neon" id="btnAddTeamMember">+ Membro</button>` : ""}
        </h3>
        <div id="roleAssign">
          ${team.members.map(m => {
            const isMe = isLocalMember(m);
            const targetLevel = getRoleLevel(m.role || "member");
            const canEditThis = canManageAny && !isMe && viewerLevel > targetLevel;
            const allowedRoles = canEditThis
              ? ROLE_OPTIONS.filter(r => getRoleLevel(r.id) < viewerLevel)
              : ROLE_OPTIONS;
            return `
              <div class="role-assign-row">
                <button type="button" data-role-profile="${esc(m.id)}"
                        style="display:flex;align-items:center;gap:8px;min-width:0;background:none;border:none;padding:0;color:var(--text);cursor:pointer;text-align:left;">
                  <span class="role-badge ${esc(m.role || "member")}" style="${getRoleBadgeStyle(m.role)}">${esc(ROLE_OPTIONS.find(r => r.id === (m.role || "member"))?.short || "Membro")}</span>
                  <strong style="font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(m.name || m.id)}</strong>
                </button>
                <div style="display:flex;align-items:center;gap:6px;">
                  <select class="role-assign" data-member-id="${esc(m.id)}" ${!canEditThis ? "disabled" : ""}>
                    ${allowedRoles.map(r => `<option value="${r.id}" ${m.role === r.id ? "selected" : ""}>${r.label}</option>`).join("")}
                  </select>
                  ${canEditThis ? `<button type="button" class="icon-btn" style="width:26px;height:26px;font-size:11px;" data-rm-member="${esc(m.id)}" title="Remover">✕</button>` : ""}
                </div>
              </div>
            `;
          }).join("")}
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll("[data-role-profile]").forEach(btn => {
    btn.onclick = () => {
      const m = team.members.find(x => x.id === btn.dataset.roleProfile || x.name === btn.dataset.roleProfile);
      if (m) openMemberProfileWindow(m, team, ui);
    };
  });

  if (!canManageAny) return;

  container.querySelector("#btnAddTeamMember")?.addEventListener("click", () => {
    ui.promptModal("Adicionar Membro", "Nome do membro da equipe", "Ex: Ana (Produção)", (name) => {
      if (!team.members.some(m => m.name.toLowerCase() === name.toLowerCase())) {
        team.members.push({ id: name, name, role: "member", color: "#38bdf8", permOverrides: {} });
        logTeamActivity(`adicionou ${name} à equipe`);
        store.save(true);
        ui.toast(`Membro "${name}" adicionado!`);
      }
    });
  });

  if (isAdmin) {
    container.querySelectorAll(".perm-chk").forEach(chk => {
      chk.onchange = () => {
        const role = chk.dataset.role;
        const perm = chk.dataset.perm;
        team.roles[role] = team.roles[role] || {};
        team.roles[role][perm] = chk.checked;
        store.save(true, true);
        collab.broadcastTeamPermChange?.(role, team.roles[role]);
      };
    });
  }

  container.querySelectorAll(".role-assign").forEach(sel => {
    sel.onchange = () => {
      const memberId = sel.dataset.memberId;
      const role = sel.value;
      const member = team.members.find(m => m.id === memberId);
      if (!member) return;
      if (getRoleLevel(role) >= viewerLevel || getRoleLevel(member.role) >= viewerLevel) {
        ui.toast("Alteração fora da sua hierarquia de cargo.");
        renderRolesTab(container, team, ui);
        return;
      }
      member.role = role;
      logTeamActivity(`alterou o cargo de ${member.name} para ${getRoleLabel(role)}`);
      store.save(true);
      collab.broadcastTeamRoleAssign?.(memberId, role);
      ui.toast(`Cargo de ${member.name} atualizado para ${getRoleLabel(role)}.`);
    };
  });

  container.querySelectorAll("[data-rm-member]").forEach(btn => {
    btn.onclick = () => {
      const id = btn.dataset.rmMember;
      const target = team.members.find(m => m.id === id);
      if (!target || getRoleLevel(target.role) >= viewerLevel) return;
      ui.confirmModal("Remover Membro?", `Remover "${target.name || id}" da equipe?`, () => {
        team.members = team.members.filter(m => m.id !== id);
        logTeamActivity(`removeu ${target.name || id} da equipe`);
        store.save(true);
      });
    };
  });
}
