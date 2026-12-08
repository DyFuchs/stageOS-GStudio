import { store } from "../store.js";
import { collab } from "../collab.js";
import { renderMentionLinks, extractMentionPillsHtml } from "../mentions.js";
import { esc, nextSeqId, todayLocalYMD } from "../utils/helpers.js";
import { svgIcon } from "../utils/icons.js";
import { mountRichTextEditor, renderRichHtml } from "../utils/richtext.js";
import { openFloatingWindow, closeFloatingWindow } from "../utils/window-manager.js";
import { notifyTask } from "./notifications.js";

let viewMode = "list";
let qSearch = "";
let fPhase = "";
let fPrio = "";
let fOwner = "";
let onlyMine = false;
let compactTasksMode = false;
let bulkSelectMode = false;
const selectedTaskIds = new Set();

async function exportTasksFile(proj, tasks, format, ui) {
  const safeProj = (proj.name || "STAGEOS").replace(/[^\w\d-]+/g, "_");
  let content = "";
  let filename = "";
  let mime = "text/plain;charset=utf-8;";

  if (format === "md") {
    filename = `${safeProj}_tarefas_${todayLocalYMD()}.md`;
    mime = "text/markdown;charset=utf-8;";
    content = `# Checklist de Tarefas — ${proj.name}\n\n` + tasks.map(t => {
      const box = (t.done || t.status === "done") ? "x" : " ";
      const owners = getOwners(t).join(", ");
      const subs = (t.subtasks || []).map(s => `  - [${s.done ? "x" : " "}] ${s.title}`).join("\n");
      return `- [${box}] **${t.id}** ${t.title} _(${t.priority || "Média"}${owners ? ` • ${owners}` : ""}${t.due ? ` • ${t.due}` : ""})_${subs ? `\n${subs}` : ""}`;
    }).join("\n");
  } else {
    filename = `${safeProj}_tarefas_${todayLocalYMD()}.csv`;
    mime = "text/csv;charset=utf-8;";
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [
      ["ID", "Titulo", "Status", "Prioridade", "Responsaveis", "Fases", "Inicio", "Termino", "Tags", "Tempo(s)"].map(q).join(","),
      ...tasks.map(t => [
        t.id, t.title, t.done ? "Concluído" : (t.status || "todo"),
        t.priority || "Média", getOwners(t).join("; "), getPhases(t).join("; "),
        [t.startDate || "", t.startTime || ""].filter(Boolean).join(" "),
        [t.dueDate || t.due || "", t.endTime || ""].filter(Boolean).join(" "),
        (t.tags || []).join("; "), Number(t.timeSpentSec || 0)
      ].map(q).join(","))
    ];
    content = "\uFEFF" + rows.join("\r\n");
  }

  if (window.electronAPI?.saveTxt) {
    const res = await window.electronAPI.saveTxt({ filename, text: content });
    if (res?.ok) ui?.toast?.(`${tasks.length} tarefa(s) exportada(s) em .${format}!`);
  } else {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([content], { type: mime }));
    a.download = filename;
    a.click();
    ui?.toast?.(`${tasks.length} tarefa(s) exportada(s) em .${format}!`);
  }
}

const taskDrafts = new Map();
// activeTaskEditors: winId -> { winId, draftKey, taskId, projId, isEdit, existingRef, state, bodyEl, rtHandle, handle }
const activeTaskEditors = new Map();
let lastUiRef = null;

// Live Task Timer (Time Tracker)
let activeTimerTaskId = null;
let activeTimerInterval = null;
let activeTimerTickCount = 0;

function formatTimerSec(totalSec) {
  const s = Math.max(0, Math.floor(Number(totalSec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function updateLiveTimerBadges(taskId, totalSec, running) {
  document.querySelectorAll(`[data-timer-badge="${CSS.escape(taskId)}"]`).forEach(el => {
    el.classList.toggle("running", running);
    el.innerHTML = `${svgIcon(running ? "stop" : "play", 10)} <span>${formatTimerSec(totalSec)}</span>`;
  });
}

function stopActiveTimer(silent = false) {
  if (activeTimerInterval) {
    clearInterval(activeTimerInterval);
    activeTimerInterval = null;
  }
  const prevId = activeTimerTaskId;
  activeTimerTaskId = null;
  activeTimerTickCount = 0;
  if (prevId) {
    const proj = store.getActiveProject();
    const t = proj?.tasks?.find(x => x.id === prevId);
    updateLiveTimerBadges(prevId, t?.timeSpentSec || 0, false);
    if (!silent) store.save(true, true);
  }
}

function toggleTaskTimer(taskId) {
  const proj = store.getActiveProject();
  const task = proj?.tasks?.find(x => x.id === taskId);
  if (!task) return;

  if (activeTimerTaskId === taskId) {
    stopActiveTimer(false);
    return;
  }
  if (activeTimerTaskId) stopActiveTimer(true);

  activeTimerTaskId = taskId;
  activeTimerTickCount = 0;
  task.timeSpentSec = Number(task.timeSpentSec || 0);
  updateLiveTimerBadges(taskId, task.timeSpentSec, true);

  activeTimerInterval = setInterval(() => {
    const curProj = store.getActiveProject();
    const curTask = curProj?.tasks?.find(x => x.id === activeTimerTaskId);
    if (!curTask) {
      stopActiveTimer(true);
      return;
    }
    curTask.timeSpentSec = Number(curTask.timeSpentSec || 0) + 1;
    updateLiveTimerBadges(curTask.id, curTask.timeSpentSec, true);
    activeTimerTickCount++;
    if (activeTimerTickCount % 15 === 0) store.save(true, true);
  }, 1000);
}

function isUiObject(val) {
  return Boolean(val && typeof val === "object" && (typeof val.toast === "function" || typeof val.openModal === "function"));
}

function stripTags(html) {
  return String(html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function prioClass(p) {
  if (p === "Crítica") return "chip-danger";
  if (p === "Alta") return "chip-warn";
  if (p === "Média") return "chip-blue";
  return "chip-purple";
}

function formatShortDateBR(ymd) {
  const m = String(ymd || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(ymd || "");
  return `${m[3]}/${m[2]}`;
}

export function formatTaskSchedule(t) {
  if (!t) return "—";
  const sd = t.startDate && /^\d{4}-\d{2}-\d{2}/.test(t.startDate) ? t.startDate.slice(0, 10) : "";
  const st = t.startTime && /^\d{1,2}:\d{2}/.test(t.startTime) ? t.startTime.slice(0, 5) : "";
  const ed = t.dueDate && /^\d{4}-\d{2}-\d{2}/.test(t.dueDate) ? t.dueDate.slice(0, 10) : "";
  const et = t.endTime && /^\d{1,2}:\d{2}/.test(t.endTime) ? t.endTime.slice(0, 5) : "";

  if (sd && ed) {
    if (sd === ed) {
      if (st && et) return `${formatShortDateBR(sd)} ${st}–${et}`;
      if (st) return `${formatShortDateBR(sd)} ${st}`;
      if (et) return `${formatShortDateBR(sd)} até ${et}`;
      return formatShortDateBR(sd);
    }
    const left = `${formatShortDateBR(sd)}${st ? ` ${st}` : ""}`;
    const right = `${formatShortDateBR(ed)}${et ? ` ${et}` : ""}`;
    return `${left} → ${right}`;
  }
  if (sd) return `${formatShortDateBR(sd)}${st ? ` ${st}` : ""}`;
  if (ed) return `${formatShortDateBR(ed)}${et ? ` ${et}` : (st ? ` ${st}` : "")}`;
  return t.due || "—";
}

function computeScheduleSpanLabel(startDate, startTime, dueDate, endTime) {
  const sDate = startDate || dueDate;
  const eDate = dueDate || startDate;
  if (!sDate || !eDate) return "";
  if (!startTime && !endTime) {
    const sDay = new Date(`${sDate}T00:00:00`).getTime();
    const eDay = new Date(`${eDate}T00:00:00`).getTime();
    if (!Number.isFinite(sDay) || !Number.isFinite(eDay)) return "";
    if (eDay < sDay) return "Término antes do início";
    const diffDays = Math.round((eDay - sDay) / 86400000);
    if (diffDays === 0) return "Dia inteiro";
    return `${diffDays + 1} dias`;
  }
  const sT = startTime || "00:00";
  const eT = endTime || (startTime ? startTime : "23:59");
  const sMs = new Date(`${sDate}T${sT}:00`).getTime();
  const eMs = new Date(`${eDate}T${eT}:00`).getTime();
  if (!Number.isFinite(sMs) || !Number.isFinite(eMs)) return "";
  if (eMs < sMs) return "Término antes do início";
  const diffMin = Math.round((eMs - sMs) / 60000);
  if (diffMin === 0) return "";
  if (diffMin < 60) return `${diffMin}min`;
  const totalH = Math.floor(diffMin / 60);
  const remM = diffMin % 60;
  if (totalH < 24) return `${totalH}h${remM ? String(remM).padStart(2, "0") + "m" : ""}`;
  const days = Math.floor(totalH / 24);
  const remH = totalH % 24;
  return `${days}d${remH ? ` ${remH}h` : ""}`;
}

function getOwners(t) {
  if (Array.isArray(t.owners) && t.owners.length) return t.owners;
  if (t.owner) return t.owner.split(/[,/]/).map(s => s.trim()).filter(Boolean);
  return [];
}

function getPendingBlockers(proj, task) {
  const ids = Array.isArray(task?.blockedBy) ? task.blockedBy : [];
  if (!ids.length) return [];
  const tasks = proj?.tasks || [];
  return ids.map(id => tasks.find(x => x.id === id)).filter(dep => dep && !dep.done && dep.status !== "done");
}

function duplicateTask(proj, task, ui) {
  if (!proj || !task) return;
  const now = Date.now();
  store.pushUndoSnapshot?.(`Duplicar tarefa ${task.id}`);
  const copy = structuredClone(task);
  copy.id = nextSeqId(proj.tasks || [], "T");
  copy.title = `${task.title} (Cópia)`;
  copy.done = false;
  copy.status = "todo";
  copy.doneAt = null;
  copy.createdAt = now;
  copy.inProgressAt = now;
  copy.timeSpentSec = 0;
  copy.columnHistory = [{ col: "todo", at: now }];
  proj.tasks.unshift(copy);
  store.save(true, false);
  ui?.toast?.(`Tarefa duplicada como ${copy.id}!`);
}

function getPhases(t) {
  if (Array.isArray(t.phases) && t.phases.length) return t.phases;
  if (t.phase) return [t.phase];
  return [];
}

function getProjectPhases(proj) {
  const set = new Set();
  if (typeof store.getProjectPhases === "function") {
    (store.getProjectPhases(proj) || []).forEach(p => { if (p?.name) set.add(p.name); });
  }
  (proj.tasks || []).forEach(t => getPhases(t).forEach(p => set.add(p)));
  (proj.customTags || []).filter(c => c.type === "phase").forEach(c => set.add(c.name));
  return Array.from(set);
}

function getRoomUsers() {
  const names = new Set([store.session.name]);
  for (const p of collab.peers.values()) {
    if (p.user?.name) names.add(p.user.name);
  }
  const proj = store.getActiveProject();
  (proj?.team?.members || []).forEach(m => { if (m?.name) names.add(m.name); });
  return Array.from(names).filter(Boolean);
}

function ensureKanbanSettings(proj) {
  const s = store.state.settings || {};
  if (!proj) {
    return {
      wipLimits: s.wipLimits || { backlog: 0, todo: 5, doing: 3, review: 2, done: 0 },
      autoPromoteReviewEnabled: Boolean(s.autoPromoteReviewEnabled),
      autoPromoteReviewHours: Number(s.autoPromoteReviewHours) || 48,
      experiments: Array.isArray(s.experiments) ? s.experiments : []
    };
  }
  if (!proj.kanbanSettings || typeof proj.kanbanSettings !== "object") {
    proj.kanbanSettings = {
      wipLimits: structuredClone(s.wipLimits || { backlog: 0, todo: 5, doing: 3, review: 2, done: 0 }),
      autoPromoteReviewEnabled: Boolean(s.autoPromoteReviewEnabled),
      autoPromoteReviewHours: Number(s.autoPromoteReviewHours) || 48,
      experiments: structuredClone(Array.isArray(s.experiments) ? s.experiments : []),
      activeKanbanPresetId: store.state.activeKanbanPresetId || null,
      kanbanPresets: null
    };
  }
  const ks = proj.kanbanSettings;
  if (!ks.wipLimits || typeof ks.wipLimits !== "object") {
    ks.wipLimits = { backlog: 0, todo: 5, doing: 3, review: 2, done: 0 };
  }
  if (!Array.isArray(ks.experiments)) ks.experiments = [];
  if (typeof ks.autoPromoteReviewHours !== "number" || ks.autoPromoteReviewHours < 1) {
    ks.autoPromoteReviewHours = 48;
  }
  return ks;
}

function syncKanbanSettingsToStore(proj) {
  if (!proj?.kanbanSettings) return;
  const ks = proj.kanbanSettings;
  store.state.settings.wipLimits = structuredClone(ks.wipLimits);
  store.state.settings.autoPromoteReviewEnabled = Boolean(ks.autoPromoteReviewEnabled);
  store.state.settings.autoPromoteReviewHours = Number(ks.autoPromoteReviewHours) || 48;
  store.state.settings.experiments = structuredClone(ks.experiments || []);
  if (Array.isArray(ks.kanbanPresets) && ks.kanbanPresets.length) {
    store.state.kanbanPresets = structuredClone(ks.kanbanPresets);
  }
  if (ks.activeKanbanPresetId) {
    store.state.activeKanbanPresetId = ks.activeKanbanPresetId;
  }
}

function runAutoPromoteCheck(proj) {
  if (!proj) return 0;
  const ks = ensureKanbanSettings(proj);
  if (!ks.autoPromoteReviewEnabled) return 0;
  const thresholdMs = Math.max(1, Number(ks.autoPromoteReviewHours) || 48) * 3600 * 1000;
  const now = Date.now();
  let promoted = 0;
  for (const t of (proj.tasks || [])) {
    if (t.done || t.status !== "review") continue;
    let enteredReviewAt = t.inProgressAt || t.createdAt || now;
    if (Array.isArray(t.columnHistory) && t.columnHistory.length) {
      const last = t.columnHistory[t.columnHistory.length - 1];
      if (last?.col === "review" && last.at) enteredReviewAt = last.at;
    }
    if (now - enteredReviewAt >= thresholdMs) {
      t.status = "done";
      t.done = true;
      t.doneAt = now;
      t.columnHistory = t.columnHistory || [];
      t.columnHistory.push({ col: "done", at: now, auto: true });
      promoted++;
    }
  }
  if (promoted > 0) {
    store.aggregateThroughput();
    store.save(true, true);
  }
  return promoted;
}

export function setTasksOwnerFilter(ownerName) {
  fOwner = String(ownerName || "").trim();
  if (fOwner) onlyMine = false;
}

export function getActiveKanbanPreset() {
  const proj = store.getActiveProject();
  const presets = (Array.isArray(proj?.kanbanSettings?.kanbanPresets) && proj.kanbanSettings.kanbanPresets.length)
    ? proj.kanbanSettings.kanbanPresets
    : (store.state.kanbanPresets || []);
  const activeId = proj?.kanbanSettings?.activeKanbanPresetId || store.state.activeKanbanPresetId;
  return presets.find(p => p.id === activeId) || presets[0] || {
    id: "kp-fallback",
    name: "Padrão",
    cols: [
      { id: "backlog", label: "Backlog",      c1: "#475569", c2: "#334155" },
      { id: "todo",    label: "A Fazer",      c1: "#38bdf8", c2: "#6366f1" },
      { id: "doing",   label: "Em Andamento", c1: "#a855f7", c2: "#ec4899" },
      { id: "review",  label: "Revisão",      c1: "#f59e0b", c2: "#f97316" },
      { id: "done",    label: "Concluído",    c1: "#00f0b5", c2: "#22c55e" }
    ]
  };
}

// Compatibility shim: Acesso Rápido orb now unifies all floating windows + Hub Multiplayer
export function renderTaskDock(_ui) {
  const legacy = document.getElementById("taskDockRoot");
  if (legacy && legacy.innerHTML) legacy.innerHTML = "";
  try { window.collab?.renderHub?.(); } catch (_) {}
}

export function applyRemoteCoedit(patch) {
  if (!patch) return;
  for (const entry of activeTaskEditors.values()) {
    if (entry.state.taskId !== patch.taskId) continue;
    Object.assign(entry.state, patch);
    if (entry.bodyEl) {
      if (patch.title !== undefined) {
        const el = entry.bodyEl.querySelector("#feTitle");
        if (el && document.activeElement !== el) el.value = patch.title;
      }
      if (patch.notes !== undefined && entry.rtHandle) {
        if (document.activeElement !== entry.rtHandle.surface) {
          entry.rtHandle.setHtml(patch.notes);
        }
      }
      if (patch.priority !== undefined) {
        const el = entry.bodyEl.querySelector("#fePrio");
        if (el) el.value = patch.priority;
      }
      if (patch.status !== undefined) {
        const el = entry.bodyEl.querySelector("#feStatus");
        if (el) el.value = patch.status;
      }
    }
  }
  renderTaskDock();
}

export function closeFloatingTaskEditor() {
  for (const winId of Array.from(activeTaskEditors.keys())) {
    closeFloatingWindow(winId);
  }
  activeTaskEditors.clear();
  collab.broadcastWindowState(null);
  renderTaskDock();
}

/**
 * Opens a unified floating window to create or edit a task.
 * Defensively accepts BOTH:
 * - openTaskModal(existing, ui, opts)  [new contract]
 * - openTaskModal(ui, existing, opts)  [legacy callers]
 */
export function openTaskModal(arg1 = null, arg2 = null, arg3 = {}) {
  let existing = null;
  let ui = null;
  let opts = {};

  if (isUiObject(arg1)) {
    ui = arg1;
    existing = arg2 && !isUiObject(arg2) ? arg2 : null;
    opts = arg3 || {};
  } else {
    existing = arg1 || null;
    ui = isUiObject(arg2) ? arg2 : null;
    opts = arg3 || {};
  }

  const uiCtx = ui || lastUiRef || window.stageUi;
  if (uiCtx) lastUiRef = uiCtx;
  const proj = store.getActiveProject();
  if (!proj) return;

  const isEdit = Boolean(existing && existing.id);
  const draftKey = isEdit ? `${proj.id}::${existing.id}` : `${proj.id}::__NEW_${Date.now().toString(36)}__`;
  const winId = isEdit ? `task-${existing.id}` : `task-new-${Date.now().toString(36)}`;

  const savedDraft = taskDrafts.get(draftKey);
  const hasDraft = Boolean(savedDraft);
  const kanbanCols = getActiveKanbanPreset().cols;
  const prefillOwner = String(opts?.prefillOwner || "").trim();

  const initialOwners = isEdit
    ? getOwners(existing)
    : (prefillOwner ? [prefillOwner] : []);

  const state = savedDraft ? structuredClone(savedDraft) : {
    taskId: existing?.id || "Nova",
    title: existing?.title || "",
    phases: isEdit ? getPhases(existing) : [],
    priority: existing?.priority || "Média",
    status: existing?.status || (kanbanCols[0]?.id || "todo"),
    startDate: existing?.startDate || "",
    startTime: existing?.startTime || "",
    dueDate: existing?.dueDate || proj.date || "",
    endTime: existing?.endTime || "",
    reminderMinutes: Number(existing?.reminderMinutes ?? 0),
    owners: initialOwners,
    tags: [...(existing?.tags || [])],
    blockedBy: [...(existing?.blockedBy || [])],
    notes: existing?.notes || "",
    threads: structuredClone(existing?.threads || [])
  };

  if (prefillOwner && !state.owners.includes(prefillOwner)) {
    state.owners.push(prefillOwner);
  }

  const roomUsers = getRoomUsers();
  const knownPhases = getProjectPhases(proj);

  const entry = {
    winId,
    draftKey,
    taskId: state.taskId,
    projId: proj.id,
    isEdit,
    existingRef: existing,
    state,
    bodyEl: null,
    rtHandle: null,
    handle: null
  };

  const syncRemoteAndDraft = () => {
    taskDrafts.set(draftKey, structuredClone(state));
    collab.broadcastWindowState({
      taskId: state.taskId,
      title: state.title,
      priority: state.priority,
      status: state.status,
      phases: state.phases,
      owners: state.owners,
      tags: state.tags,
      notes: state.notes
    });
  };

  const renderBody = (body, handle) => {
    entry.bodyEl = body;
    entry.handle = handle;

    if (entry.rtHandle) {
      state.notes = entry.rtHandle.getHtml();
      try { entry.rtHandle.destroy(); } catch (_) {}
      entry.rtHandle = null;
    }

    const colsNow = getActiveKanbanPreset().cols;
    const pillsHtml = extractMentionPillsHtml(`${state.title} ${stripTags(state.notes)}`);

    body.innerHTML = `
      <div class="field">
        <label>Título da Tarefa (use @ contato/arquivo/finança ou # tag)</label>
        <input type="text" id="feTitle" data-mentions="1" value="${esc(state.title)}" placeholder="Ex: Confirmar rider técnico com @Locadora" data-collab-id="fe-title-${esc(existing?.id || "new")}">
      </div>

      <div class="meta-compact-grid" style="grid-template-columns:repeat(3,minmax(0,1fr));">
        <div class="field"><label>Prioridade</label>
          <select id="fePrio">${["Crítica", "Alta", "Média", "Baixa"].map(p => `<option ${state.priority === p ? "selected" : ""}>${p}</option>`).join("")}</select>
        </div>
        <div class="field"><label>Coluna / Status</label>
          <select id="feStatus">${colsNow.map(c => `<option value="${esc(c.id)}" ${state.status === c.id ? "selected" : ""}>${esc(c.label)}</option>`).join("")}</select>
        </div>
        <div class="field"><label>Lembrete</label>
          <select id="feRem">
            <option value="0" ${Number(state.reminderMinutes) === 0 ? "selected" : ""}>Sem lembrete</option>
            <option value="15" ${Number(state.reminderMinutes) === 15 ? "selected" : ""}>15 min antes</option>
            <option value="30" ${Number(state.reminderMinutes) === 30 ? "selected" : ""}>30 min antes</option>
            <option value="60" ${Number(state.reminderMinutes) === 60 ? "selected" : ""}>1 hora antes</option>
            <option value="1440" ${Number(state.reminderMinutes) === 1440 ? "selected" : ""}>1 dia antes</option>
          </select>
        </div>
      </div>

      <div class="task-schedule-card">
        <div class="task-schedule-head">
          <span class="task-schedule-title">${svgIcon("calendar", 13)} Cronograma (Início & Término)</span>
          <div style="display:flex;align-items:center;gap:6px;">
            <span class="chip chip-cyan mono" id="feSchedDuration" style="${computeScheduleSpanLabel(state.startDate, state.startTime, state.dueDate, state.endTime) ? "" : "display:none;"}">${esc(computeScheduleSpanLabel(state.startDate, state.startTime, state.dueDate, state.endTime))}</span>
            <button type="button" class="micro-btn" id="feClearTimes" title="Limpar horários">Limpar horas</button>
          </div>
        </div>
        <div class="task-schedule-grid">
          <div class="task-sched-col">
            <span class="task-sched-label">Início</span>
            <div class="task-dt-pair">
              <input type="date" id="feStartDate" value="${esc(state.startDate || "")}" aria-label="Data de início">
              <input type="time" id="feStartTime" value="${esc(state.startTime || "")}" aria-label="Hora de início">
            </div>
          </div>
          <div class="task-sched-col">
            <span class="task-sched-label">Término / Prazo</span>
            <div class="task-dt-pair">
              <input type="date" id="feDate" value="${esc(state.dueDate || "")}" aria-label="Data de término">
              <input type="time" id="feEndTime" value="${esc(state.endTime || "")}" aria-label="Hora de término">
            </div>
          </div>
        </div>
      </div>

      <div class="field">
        <label>Fases do Evento (Enter ou vírgula)</label>
        <div class="tag-box">
          ${state.phases.map((ph, i) => `<span class="chip chip-blue">${esc(ph)} <button type="button" class="tag-x" data-rm-phase="${i}">✕</button></span>`).join("")}
          <input type="text" id="fePhaseInp" placeholder="Ex: Pré-Produção, Dia do Evento...">
        </div>
        ${knownPhases.length ? `
          <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:5px;align-items:center;">
            <span style="font-size:10.5px;color:var(--muted);">Cadastradas:</span>
            ${knownPhases.slice(0, 6).map(ph => `<button type="button" class="micro-btn" data-add-phase="${esc(ph)}">+ ${esc(ph)}</button>`).join("")}
          </div>
        ` : ""}
      </div>

      <div class="field">
        <label>Responsáveis (Enter ou vírgula)</label>
        <div class="tag-box">
          ${state.owners.map((o, i) => `<span class="chip chip-cyan">${svgIcon("user", 11)} ${esc(o)} <button type="button" class="tag-x" data-rm-owner="${i}">✕</button></span>`).join("")}
          <input type="text" id="feOwnerInp" placeholder="Adicionar responsável...">
        </div>
        ${roomUsers.length ? `
          <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:5px;align-items:center;">
            <span style="font-size:10.5px;color:var(--muted);">Equipe:</span>
            ${roomUsers.slice(0, 8).map(u => `<button type="button" class="micro-btn" data-add-room-user="${esc(u)}">+ ${esc(u)}</button>`).join("")}
          </div>
        ` : ""}
      </div>

      <div class="field">
        <label>Tags (Enter ou vírgula)</label>
        <div class="tag-box">
          ${state.tags.map((tg, i) => `<span class="chip chip-purple">#${esc(tg)} <button type="button" class="tag-x" data-rm-tag="${i}">✕</button></span>`).join("")}
          <input type="text" id="feTagInp" placeholder="Ex: Som, Marketing, Jurídico...">
        </div>
      </div>

      <div class="field">
        <label>Dependências (Bloqueada por outras tarefas)</label>
        <div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:5px;">
          ${(state.blockedBy || []).map((bid, i) => {
            const bt = (proj.tasks || []).find(x => x.id === bid);
            return `<span class="task-blocked-badge">${svgIcon("lock", 10)} ${esc(bid)}${bt ? `: ${esc(bt.title.slice(0, 26))}` : ""} <button type="button" class="tag-x" data-rm-dep="${i}">✕</button></span>`;
          }).join("") || `<span style="font-size:11px;color:var(--muted);">Sem dependências.</span>`}
        </div>
        <select id="feAddDepSel" style="font-size:12px;padding:5px 28px 5px 8px;">
          <option value="">+ Adicionar tarefa predecessora...</option>
          ${(proj.tasks || []).filter(x => x.id !== existing?.id && !(state.blockedBy || []).includes(x.id)).slice(0, 60).map(x => `<option value="${esc(x.id)}">${esc(x.id)} — ${esc(x.title.slice(0, 48))} (${x.done ? "Concluída" : "Pendente"})</option>`).join("")}
        </select>
      </div>

      <div class="field">
        <label>Descrição & Detalhes (editor completo com checklist, /templates e @menções)</label>
        <div id="feNotesMount"></div>
        <div id="feMentionBar" style="display:flex;flex-wrap:wrap;gap:5px;margin-top:6px;">${pillsHtml}</div>
      </div>

      <div class="field" style="margin-top:4px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <label style="margin:0;">${svgIcon("messages", 12)} Comentários & Threads (${(state.threads || []).length})</label>
          <button type="button" class="micro-btn" id="feNewThread">+ Nova Thread</button>
        </div>
        <div id="feThreadsList">
          ${(state.threads || []).map((th, ti) => `
            <div class="thread-box">
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;">
                <strong>${svgIcon("messages", 12)} ${esc(th.title)}</strong>
                <span style="font-size:10.5px;color:var(--muted);">${(th.messages || []).length} msg</span>
              </div>
              ${(th.messages || []).map(m => `
                <div class="thread-msg">
                  <div style="font-size:10.5px;color:var(--muted);"><strong style="color:var(--neon-cyan);">${esc(m.author)}</strong> • ${esc(m.ts)}</div>
                  <div>${renderMentionLinks(m.text)}</div>
                </div>
              `).join("")}
              <div style="display:flex;gap:6px;margin-top:7px;">
                <input type="text" data-th-inp="${ti}" data-mentions="1" placeholder="Responder (@contato ou #tag)..." style="padding:5px 8px;font-size:12px;">
                <button type="button" class="btn btn-sm" data-th-send="${ti}">Enviar</button>
              </div>
            </div>
          `).join("") || `<div style="font-size:11.5px;color:var(--muted);">Nenhuma thread ainda.</div>`}
        </div>
      </div>

      <div class="floating-foot" style="margin:auto -16px -14px -16px;">
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          ${isEdit ? `<button type="button" class="task-timer-pill ${activeTimerTaskId === existing.id ? "running" : ""}" id="feTimerBtn" data-timer-badge="${esc(existing.id)}" title="Iniciar / pausar cronômetro da tarefa">${svgIcon(activeTimerTaskId === existing.id ? "stop" : "play", 10)} <span>${formatTimerSec(existing.timeSpentSec || 0)}</span></button>` : ""}
          ${taskDrafts.has(draftKey) ? `<button type="button" class="btn btn-sm btn-ghost" id="feDiscardDraft">Descartar Rascunho</button>` : `<span style="font-size:11px;color:var(--muted);">${hasDraft ? "Rascunho restaurado" : "Rascunho automático"}</span>`}
        </div>
        <div style="display:flex;gap:8px;">
          ${isEdit ? `<button type="button" class="btn btn-sm btn-ghost" id="feDupTask" title="Duplicar tarefa">${svgIcon("duplicate", 13)} Duplicar</button>` : ""}
          <button type="button" class="btn btn-sm btn-ghost" id="feCancel">Fechar</button>
          <button type="button" class="btn btn-sm btn-neon" id="feSave">${isEdit ? "Salvar Alterações" : "Criar Tarefa"}</button>
        </div>
      </div>
    `;

    const refreshPills = () => {
      const bar = body.querySelector("#feMentionBar");
      if (bar) bar.innerHTML = extractMentionPillsHtml(`${state.title} ${stripTags(state.notes)}`);
    };

    entry.rtHandle = mountRichTextEditor(body.querySelector("#feNotesMount"), {
      value: state.notes || "",
      placeholder: "Escreva os detalhes completos, checklist interativo ou @menções...",
      minHeight: 145,
      collabId: `fe-notes-${existing?.id || "new"}`,
      enableMentions: true,
      onChange: (html) => {
        state.notes = html;
        refreshPills();
        syncRemoteAndDraft();
      }
    });

    body.querySelector("#feTitle").oninput = (e) => {
      state.title = e.target.value;
      handle.setTitle(state.title.trim() ? `${isEdit ? existing.id + ": " : ""}${state.title.trim()}` : (isEdit ? `Editar ${existing.id}` : "Nova Tarefa"));
      refreshPills();
      syncRemoteAndDraft();
    };
    body.querySelector("#fePrio").onchange = (e) => { state.priority = e.target.value; syncRemoteAndDraft(); };
    body.querySelector("#feStatus").onchange = (e) => { state.status = e.target.value; syncRemoteAndDraft(); };
    const updateScheduleChip = () => {
      const chip = body.querySelector("#feSchedDuration");
      if (!chip) return;
      const lbl = computeScheduleSpanLabel(state.startDate, state.startTime, state.dueDate, state.endTime);
      chip.textContent = lbl;
      chip.style.display = lbl ? "" : "none";
      chip.classList.toggle("chip-danger", lbl.includes("antes"));
      chip.classList.toggle("chip-cyan", !lbl.includes("antes"));
    };
    body.querySelector("#feStartDate").onchange = (e) => {
      state.startDate = e.target.value;
      if (state.startDate && !state.dueDate) {
        state.dueDate = state.startDate;
        body.querySelector("#feDate").value = state.dueDate;
      }
      updateScheduleChip();
      syncRemoteAndDraft();
    };
    body.querySelector("#feStartTime").onchange = (e) => {
      state.startTime = e.target.value;
      updateScheduleChip();
      syncRemoteAndDraft();
    };
    body.querySelector("#feDate").onchange = (e) => {
      state.dueDate = e.target.value;
      updateScheduleChip();
      syncRemoteAndDraft();
    };
    body.querySelector("#feEndTime").onchange = (e) => {
      state.endTime = e.target.value;
      updateScheduleChip();
      syncRemoteAndDraft();
    };
    body.querySelector("#feClearTimes").onclick = () => {
      state.startTime = "";
      state.endTime = "";
      body.querySelector("#feStartTime").value = "";
      body.querySelector("#feEndTime").value = "";
      updateScheduleChip();
      syncRemoteAndDraft();
    };
    body.querySelector("#feRem").onchange = (e) => { state.reminderMinutes = Number(e.target.value || 0); syncRemoteAndDraft(); };

    const addPhase = (val) => {
      val.split(",").map(s => s.trim()).filter(Boolean).forEach(v => { if (!state.phases.includes(v)) state.phases.push(v); });
      syncRemoteAndDraft();
      renderBody(body, handle);
    };
    const phInp = body.querySelector("#fePhaseInp");
    phInp.onkeydown = (e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); if (phInp.value.trim()) addPhase(phInp.value); } };
    body.querySelectorAll("[data-rm-phase]").forEach(b => { b.onclick = () => { state.phases.splice(Number(b.dataset.rmPhase), 1); syncRemoteAndDraft(); renderBody(body, handle); }; });
    body.querySelectorAll("[data-add-phase]").forEach(b => { b.onclick = () => addPhase(b.dataset.addPhase); });

    const addOwner = (val) => {
      val.split(",").map(s => s.trim()).filter(Boolean).forEach(v => { if (!state.owners.includes(v)) state.owners.push(v); });
      syncRemoteAndDraft();
      renderBody(body, handle);
    };
    const oInp = body.querySelector("#feOwnerInp");
    oInp.onkeydown = (e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); if (oInp.value.trim()) addOwner(oInp.value); } };
    body.querySelectorAll("[data-rm-owner]").forEach(b => { b.onclick = () => { state.owners.splice(Number(b.dataset.rmOwner), 1); syncRemoteAndDraft(); renderBody(body, handle); }; });
    body.querySelectorAll("[data-add-room-user]").forEach(b => { b.onclick = () => addOwner(b.dataset.addRoomUser); });

    const addTag = (val) => {
      val.split(",").map(s => s.trim().replace(/^#/, "")).filter(Boolean).forEach(v => { if (!state.tags.includes(v)) state.tags.push(v); });
      syncRemoteAndDraft();
      renderBody(body, handle);
    };
    const tInp = body.querySelector("#feTagInp");
    tInp.onkeydown = (e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); if (tInp.value.trim()) addTag(tInp.value); } };
    body.querySelectorAll("[data-rm-tag]").forEach(b => { b.onclick = () => { state.tags.splice(Number(b.dataset.rmTag), 1); syncRemoteAndDraft(); renderBody(body, handle); }; });

    const depSel = body.querySelector("#feAddDepSel");
    if (depSel) {
      depSel.onchange = (e) => {
        const val = e.target.value;
        if (val && !(state.blockedBy || []).includes(val)) {
          state.blockedBy = [...(state.blockedBy || []), val];
          syncRemoteAndDraft();
          renderBody(body, handle);
        }
      };
    }
    body.querySelectorAll("[data-rm-dep]").forEach(b => {
      b.onclick = () => { state.blockedBy.splice(Number(b.dataset.rmDep), 1); syncRemoteAndDraft(); renderBody(body, handle); };
    });

    const dupBtn = body.querySelector("#feDupTask");
    if (dupBtn && isEdit) {
      dupBtn.onclick = () => duplicateTask(proj, existing, uiCtx);
    }

    body.querySelector("#feNewThread").onclick = () => {
      uiCtx?.promptModal("Nova Thread de Comentários", "Assunto da thread", "Ex: Dúvida sobre rider", (title) => {
        state.threads = state.threads || [];
        state.threads.unshift({ id: "TH" + Date.now().toString(36), title, messages: [] });
        syncRemoteAndDraft();
        renderBody(body, handle);
      });
    };
    body.querySelectorAll("[data-th-send]").forEach(btn => {
      const sendReply = () => {
        const ti = Number(btn.dataset.thSend);
        const inp = body.querySelector(`[data-th-inp="${ti}"]`);
        const txt = inp?.value.trim();
        if (!txt) return;
        state.threads[ti].messages.push({
          author: store.session.name,
          ts: new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }),
          text: txt
        });
        syncRemoteAndDraft();
        renderBody(body, handle);
      };
      btn.onclick = sendReply;
      const inp = body.querySelector(`[data-th-inp="${btn.dataset.thSend}"]`);
      if (inp) inp.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); sendReply(); } };
    });

    const feTimerBtn = body.querySelector("#feTimerBtn");
    if (feTimerBtn && isEdit) {
      feTimerBtn.onclick = (e) => { e.stopPropagation(); toggleTaskTimer(existing.id); };
    }

    body.querySelector("#feCancel").onclick = () => {
      if (entry.rtHandle) state.notes = entry.rtHandle.getHtml();
      taskDrafts.set(draftKey, structuredClone(state));
      closeFloatingWindow(winId);
    };

    const disc = body.querySelector("#feDiscardDraft");
    if (disc) {
      disc.onclick = () => {
        taskDrafts.delete(draftKey);
        closeFloatingWindow(winId);
        uiCtx?.toast("Rascunho descartado.");
      };
    }

    body.querySelector("#feSave").onclick = () => {
      if (phInp.value.trim()) state.phases.push(phInp.value.trim());
      if (oInp.value.trim()) state.owners.push(oInp.value.trim());
      if (tInp.value.trim()) state.tags.push(tInp.value.trim().replace(/^#/, ""));
      if (entry.rtHandle) state.notes = entry.rtHandle.getHtml();

      const title = state.title.trim();
      if (!title) return uiCtx?.toast("Informe o título da tarefa.");
      const phasesUniq = [...new Set(state.phases)];
      const ownersUniq = [...new Set(state.owners)];
      const now = Date.now();
      const isDone = state.status === "done";
      const data = {
        title,
        phases: phasesUniq.length ? phasesUniq : ["Geral"],
        phase: phasesUniq[0] || "Geral",
        priority: state.priority,
        status: state.status,
        done: isDone,
        owners: ownersUniq,
        owner: ownersUniq.join(", "),
        due: state.dueDate || existing?.due || "Contínuo",
        startDate: state.startDate || "",
        startTime: state.startTime || "",
        dueDate: state.dueDate || "",
        endTime: state.endTime || "",
        reminderMinutes: Number(state.reminderMinutes || 0),
        tags: [...new Set(state.tags)],
        blockedBy: [...new Set(state.blockedBy || [])],
        notes: (state.notes || "").trim(),
        threads: state.threads || []
      };

      store.pushUndoSnapshot?.(isEdit ? `Editar tarefa ${existing.id}` : `Criar tarefa ${title}`);

      let savedTask;
      if (isEdit) {
        const prevStatus = existing.status;
        Object.assign(existing, data);
        if (prevStatus !== data.status) {
          existing.columnHistory = existing.columnHistory || [];
          existing.columnHistory.push({ col: data.status, at: now });
          if (isDone) existing.doneAt = now;
        }
        savedTask = existing;
      } else {
        proj.tasks = proj.tasks || [];
        savedTask = {
          id: nextSeqId(proj.tasks, "T"),
          group: "Personalizado",
          expanded: false,
          subtasks: [],
          createdAt: now,
          inProgressAt: (data.status === "doing" || data.status === "todo") ? now : null,
          doneAt: isDone ? now : null,
          columnHistory: [{ col: data.status, at: now }],
          ...data
        };
        proj.tasks.unshift(savedTask);
      }

      taskDrafts.delete(draftKey);
      closeFloatingWindow(winId);
      if (isDone) store.aggregateThroughput();
      store.save(true, false);
      notifyTask(
        isEdit ? `Tarefa ${savedTask.id} atualizada` : `Nova tarefa ${savedTask.id}`,
        savedTask.title,
        null,
        { taskId: savedTask.id }
      );
      uiCtx?.toast(isEdit ? "Tarefa atualizada!" : "Tarefa criada!");
    };
  };

  activeTaskEditors.set(winId, entry);

  openFloatingWindow({
    id: winId,
    kind: "tasks",
    title: isEdit ? `${existing.id}: ${existing.title}` : (prefillOwner ? `Nova Tarefa (${prefillOwner})` : "Nova Tarefa"),
    subtitle: isEdit ? existing.priority : "Editor de Tarefa",
    icon: "tasks",
    accent: "var(--neon-cyan)",
    width: 620,
    height: 600,
    renderBody,
    onClose: () => {
      try { entry.rtHandle?.destroy?.(); } catch (_) {}
      entry.rtHandle = null;
      activeTaskEditors.delete(winId);
      if (!activeTaskEditors.size) collab.broadcastWindowState(null);
    }
  });

  syncRemoteAndDraft();
}

function openKanbanSettingsModal(ui, initialTab = "columns") {
  const proj = store.getActiveProject();
  if (!proj) return;
  const ks = ensureKanbanSettings(proj);
  if (!Array.isArray(ks.kanbanPresets) || !ks.kanbanPresets.length) {
    ks.kanbanPresets = structuredClone(store.state.kanbanPresets || [getActiveKanbanPreset()]);
  }
  if (!ks.activeKanbanPresetId) {
    ks.activeKanbanPresetId = store.state.activeKanbanPresetId || ks.kanbanPresets[0]?.id;
  }

  let tab = initialTab;

  const renderBody = (body) => {
    const presets = ks.kanbanPresets;
    const active = presets.find(p => p.id === ks.activeKanbanPresetId) || presets[0];

    body.innerHTML = `
      <div class="seg-control" style="width:100%;justify-content:space-between;margin-bottom:8px;">
        <button type="button" class="seg-btn ${tab === "columns" ? "active" : ""}" data-kst="columns">${svgIcon("kanban", 13)} Colunas & Cores</button>
        <button type="button" class="seg-btn ${tab === "wip" ? "active" : ""}" data-kst="wip">${svgIcon("zap", 13)} WIP & Automação</button>
        <button type="button" class="seg-btn ${tab === "retro" ? "active" : ""}" data-kst="retro">${svgIcon("refresh", 13)} Retrospectiva</button>
        <button type="button" class="seg-btn ${tab === "exp" ? "active" : ""}" data-kst="exp">${svgIcon("flask", 13)} Experimentos</button>
      </div>

      ${tab === "columns" ? `
        <div class="grid-2" style="align-items:end;">
          <div class="field">
            <label>Preset / Perfil de Kanban Ativo</label>
            <select id="kmPresetSel">
              ${presets.map(p => `<option value="${esc(p.id)}" ${p.id === active.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}
            </select>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;padding-bottom:2px;">
            <button type="button" class="btn btn-sm btn-neon" id="kmNewPreset">+ Novo Preset</button>
            ${presets.length > 1 ? `<button type="button" class="btn btn-sm btn-danger" id="kmDelPreset">Excluir Preset</button>` : ""}
          </div>
        </div>

        <div class="field">
          <label>Nome deste Preset</label>
          <input type="text" id="kmPresetName" value="${esc(active.name)}">
        </div>

        <div class="section-micro" style="margin-top:4px;">
          <span>COLUNAS & GRADIENTES (${active.cols.length})</span>
          <button type="button" class="micro-btn" id="kmAddCol">+ Nova Coluna</button>
        </div>

        <div style="display:flex;flex-direction:column;gap:8px;">
          ${active.cols.map((col, idx) => `
            <div style="display:grid;grid-template-columns:1fr auto auto auto auto auto;gap:6px;align-items:center;padding:8px;border-radius:10px;border:1px solid var(--border);background:linear-gradient(90deg,${col.c1}22,${col.c2}22);">
              <input type="text" data-kc-lbl="${idx}" value="${esc(col.label)}" placeholder="Nome da coluna">
              <input type="color" data-kc-c1="${idx}" value="${esc(col.c1 || "#38bdf8")}" style="width:32px;height:30px;padding:1px;" title="Cor inicial do gradiente">
              <input type="color" data-kc-c2="${idx}" value="${esc(col.c2 || "#a855f7")}" style="width:32px;height:30px;padding:1px;" title="Cor final do gradiente">
              <button type="button" class="icon-btn" style="width:26px;height:26px;font-size:10px;" data-kc-up="${idx}" ${idx === 0 ? "disabled" : ""}>▲</button>
              <button type="button" class="icon-btn" style="width:26px;height:26px;font-size:10px;" data-kc-dn="${idx}" ${idx === active.cols.length - 1 ? "disabled" : ""}>▼</button>
              <button type="button" class="icon-btn" style="width:26px;height:26px;font-size:10px;" data-kc-del="${idx}" ${active.cols.length <= 1 ? "disabled" : ""}>✕</button>
            </div>
          `).join("")}
        </div>
      ` : ""}

      ${tab === "wip" ? `
        <div class="info-banner" style="margin-bottom:6px;">
          Configurações sincronizadas com <strong>toda a equipe na sala</strong>. Defina <strong>0</strong> para coluna sem limite WIP.
        </div>
        <div class="section-micro"><span>LIMITES WIP POR COLUNA</span></div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;">
          ${active.cols.map(col => `
            <div class="field">
              <label>${esc(col.label)}</label>
              <input type="number" min="0" max="99" data-wip-col="${esc(col.id)}" value="${Number(ks.wipLimits[col.id] || 0)}">
            </div>
          `).join("")}
        </div>

        <div class="section-micro" style="margin-top:8px;"><span>AUTO-PROMOVE REVISÃO → CONCLUÍDO</span></div>
        <div style="padding:10px 12px;border:1px solid var(--border);border-radius:10px;display:flex;flex-direction:column;gap:8px;background:rgba(255,255,255,0.025);">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;">
            <input type="checkbox" id="ksAutoPromoteChk" ${ks.autoPromoteReviewEnabled ? "checked" : ""}>
            <span>Promover automaticamente tarefas em <strong>Revisão</strong> para <strong>Concluído</strong> após o prazo</span>
          </label>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <label style="font-size:12px;color:var(--muted);">Horas em Revisão:</label>
            <input type="number" id="ksAutoPromoteHrs" min="1" max="720" value="${Number(ks.autoPromoteReviewHours || 48)}" style="width:90px;">
            <button type="button" class="btn btn-sm" id="ksRunAutoPromote">▶ Verificar Agora</button>
          </div>
        </div>
      ` : ""}

      ${tab === "retro" ? `
        <div class="info-banner" style="margin-bottom:6px;">
          Gere automaticamente o template de <strong>Retrospectiva (Start / Stop / Continue)</strong> para alinhar a equipe após ensaios, marcos ou pós-evento!
        </div>
        <div class="field">
          <label>Nome do Ciclo / Sprint / Evento</label>
          <input type="text" id="ksRetroLabel" value="${esc(`Retrospectiva ${proj.name} (${todayLocalYMD()})`)}">
        </div>
        <div class="grid-3">
          <div class="card" style="margin:0;padding:10px;border-top:3px solid var(--pos);">
            <strong style="font-size:12.5px;color:var(--pos);">▶ START (Começar)</strong>
            <p style="font-size:11.5px;color:var(--muted);margin:4px 0 0;">O que devemos começar a fazer no próximo ciclo?</p>
          </div>
          <div class="card" style="margin:0;padding:10px;border-top:3px solid var(--neg);">
            <strong style="font-size:12.5px;color:var(--neg);">⏹ STOP (Parar)</strong>
            <p style="font-size:11.5px;color:var(--muted);margin:4px 0 0;">O que gerou gargalo e devemos parar de fazer?</p>
          </div>
          <div class="card" style="margin:0;padding:10px;border-top:3px solid var(--neon-blue);">
            <strong style="font-size:12.5px;color:var(--neon-blue);">↻ CONTINUE (Continuar)</strong>
            <p style="font-size:11.5px;color:var(--muted);margin:4px 0 0;">O que funcionou muito bem e deve continuar?</p>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;">
          <button type="button" class="btn btn-neon btn-sm" id="ksGenRetroCards">${svgIcon("plus", 13)} Gerar 3 Cards no Kanban</button>
          <button type="button" class="btn btn-sm" id="ksGenRetroNote">${svgIcon("notes", 13)} Gerar Ata de Retrospectiva</button>
        </div>
      ` : ""}

      ${tab === "exp" ? `
        <div class="section-micro">
          <span>PIPELINE DE EXPERIMENTOS (A/B TRACKER) (${(ks.experiments || []).length})</span>
        </div>
        <div style="display:grid;grid-template-columns:1.3fr 1fr auto;gap:6px;align-items:end;margin-bottom:6px;">
          <div class="field"><label>Hipótese / Teste A/B</label><input type="text" id="ksExpTitle" placeholder="Ex: Lote relâmpago 24h via Instagram"></div>
          <div class="field"><label>Métrica Alvo</label><input type="text" id="ksExpMetric" placeholder="Ex: +20% conversão"></div>
          <button type="button" class="btn btn-neon btn-sm" id="ksAddExp" style="height:36px;">+ Adicionar</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;max-height:260px;overflow-y:auto;">
          ${(ks.experiments || []).map((ex, idx) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border:1px solid var(--border);border-radius:9px;background:rgba(255,255,255,0.025);flex-wrap:wrap;">
              <div style="flex:1;min-width:160px;">
                <strong style="font-size:12.5px;">${svgIcon("flask", 13)} ${esc(ex.title)}</strong>
                <div style="font-size:11px;color:var(--muted);">${esc(ex.metric || "Sem métrica")} ${ex.result ? `• Resultado: ${esc(ex.result)}` : ""}</div>
              </div>
              <div style="display:flex;align-items:center;gap:5px;">
                <select data-exp-st="${idx}" style="width:120px;padding:4px 24px 4px 7px;font-size:11.5px;">
                  ${["Planejado", "Rodando", "Validado", "Descartado"].map(st => `<option ${(ex.status || "Planejado") === st ? "selected" : ""}>${st}</option>`).join("")}
                </select>
                <button type="button" class="icon-btn" style="width:26px;height:26px;" data-exp-res="${idx}" title="Registrar resultado">${svgIcon("edit", 12)}</button>
                <button type="button" class="icon-btn" style="width:26px;height:26px;" data-exp-del="${idx}" title="Excluir">${svgIcon("close", 12)}</button>
              </div>
            </div>
          `).join("") || `<div style="font-size:12px;color:var(--muted);padding:12px;text-align:center;">Nenhum experimento A/B registrado ainda.</div>`}
        </div>
      ` : ""}

      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;padding-top:8px;border-top:1px solid var(--border);">
        <button type="button" class="btn btn-neon btn-sm" id="kmDone">Salvar & Sincronizar</button>
      </div>
    `;

    body.querySelectorAll("[data-kst]").forEach(btn => {
      btn.onclick = () => { tab = btn.dataset.kst; renderBody(body); };
    });

    if (tab === "columns") {
      body.querySelector("#kmPresetSel").onchange = (e) => {
        ks.activeKanbanPresetId = e.target.value;
        syncKanbanSettingsToStore(proj);
        store.save(true, true);
        renderBody(body);
      };
      body.querySelector("#kmPresetName").oninput = (e) => {
        active.name = e.target.value;
        syncKanbanSettingsToStore(proj);
        store.save(true, true);
      };
      body.querySelector("#kmNewPreset").onclick = () => {
        const id = "kp-" + Date.now().toString(36);
        presets.push({ id, name: `Kanban Custom ${presets.length + 1}`, cols: structuredClone(active.cols) });
        ks.activeKanbanPresetId = id;
        syncKanbanSettingsToStore(proj);
        store.save(true, true);
        renderBody(body);
      };
      const delP = body.querySelector("#kmDelPreset");
      if (delP) {
        delP.onclick = () => {
          ks.kanbanPresets = presets.filter(p => p.id !== active.id);
          ks.activeKanbanPresetId = ks.kanbanPresets[0].id;
          syncKanbanSettingsToStore(proj);
          store.save(true, true);
          renderBody(body);
        };
      }
      body.querySelector("#kmAddCol").onclick = () => {
        active.cols.push({ id: "col-" + Date.now().toString(36), label: "Nova Coluna", c1: "#00f0b5", c2: "#38bdf8" });
        syncKanbanSettingsToStore(proj);
        store.save(true, true);
        renderBody(body);
      };
      body.querySelectorAll("[data-kc-lbl]").forEach(inp => {
        inp.oninput = (e) => { active.cols[Number(inp.dataset.kcLbl)].label = e.target.value; syncKanbanSettingsToStore(proj); store.save(true, true); };
      });
      body.querySelectorAll("[data-kc-c1]").forEach(inp => {
        inp.oninput = (e) => { active.cols[Number(inp.dataset.kcC1)].c1 = e.target.value; syncKanbanSettingsToStore(proj); store.save(true, true); renderBody(body); };
      });
      body.querySelectorAll("[data-kc-c2]").forEach(inp => {
        inp.oninput = (e) => { active.cols[Number(inp.dataset.kcC2)].c2 = e.target.value; syncKanbanSettingsToStore(proj); store.save(true, true); renderBody(body); };
      });
      body.querySelectorAll("[data-kc-up]").forEach(btn => {
        btn.onclick = () => {
          const i = Number(btn.dataset.kcUp);
          if (i > 0) { [active.cols[i - 1], active.cols[i]] = [active.cols[i], active.cols[i - 1]]; syncKanbanSettingsToStore(proj); store.save(true, true); renderBody(body); }
        };
      });
      body.querySelectorAll("[data-kc-dn]").forEach(btn => {
        btn.onclick = () => {
          const i = Number(btn.dataset.kcDn);
          if (i < active.cols.length - 1) { [active.cols[i], active.cols[i + 1]] = [active.cols[i + 1], active.cols[i]]; syncKanbanSettingsToStore(proj); store.save(true, true); renderBody(body); }
        };
      });
      body.querySelectorAll("[data-kc-del]").forEach(btn => {
        btn.onclick = () => {
          active.cols.splice(Number(btn.dataset.kcDel), 1);
          syncKanbanSettingsToStore(proj);
          store.save(true, true);
          renderBody(body);
        };
      });
    }

    if (tab === "wip") {
      body.querySelectorAll("[data-wip-col]").forEach(inp => {
        inp.oninput = (e) => {
          ks.wipLimits[inp.dataset.wipCol] = Math.max(0, Number(e.target.value) || 0);
          syncKanbanSettingsToStore(proj);
          store.save(true, true);
        };
      });
      body.querySelector("#ksAutoPromoteChk").onchange = (e) => {
        ks.autoPromoteReviewEnabled = e.target.checked;
        syncKanbanSettingsToStore(proj);
        store.save(true, true);
      };
      body.querySelector("#ksAutoPromoteHrs").oninput = (e) => {
        ks.autoPromoteReviewHours = Math.max(1, Number(e.target.value) || 48);
        syncKanbanSettingsToStore(proj);
        store.save(true, true);
      };
      body.querySelector("#ksRunAutoPromote").onclick = () => {
        const prev = ks.autoPromoteReviewEnabled;
        ks.autoPromoteReviewEnabled = true;
        const count = runAutoPromoteCheck(proj);
        ks.autoPromoteReviewEnabled = prev;
        ui.toast(count > 0 ? `${count} tarefa(s) promovida(s) de Revisão para Concluído!` : "Nenhuma tarefa em Revisão atingiu o tempo limite.");
      };
    }

    if (tab === "retro") {
      body.querySelector("#ksGenRetroCards").onclick = () => {
        const label = body.querySelector("#ksRetroLabel").value.trim() || "Retrospectiva";
        const now = Date.now();
        proj.tasks = proj.tasks || [];
        const templates = [
          { title: `[START] ${label} — O que começar a fazer`, notes: "<p><strong>▶ START (Começar)</strong></p><ul><li>Práticas novas para testar no próximo ciclo:</li></ul>", prio: "Alta" },
          { title: `[STOP] ${label} — O que parar de fazer`, notes: "<p><strong>⏹ STOP (Parar)</strong></p><ul><li>Gargalos ou retrabalhos identificados:</li></ul>", prio: "Alta" },
          { title: `[CONTINUE] ${label} — O que continuar fazendo`, notes: "<p><strong>↻ CONTINUE (Continuar)</strong></p><ul><li>Acertos que devem virar padrão da equipe:</li></ul>", prio: "Média" }
        ];
        templates.forEach(tpl => {
          proj.tasks.unshift({
            id: nextSeqId(proj.tasks, "T"),
            title: tpl.title,
            phase: "Retrospectiva",
            phases: ["Retrospectiva"],
            group: "Retrospectiva",
            priority: tpl.prio,
            status: "todo",
            done: false,
            owners: [store.session.name],
            owner: store.session.name,
            due: todayLocalYMD(),
            dueDate: todayLocalYMD(),
            tags: ["retrospectiva"],
            notes: tpl.notes,
            expanded: false,
            subtasks: [],
            threads: [],
            createdAt: now,
            inProgressAt: now,
            doneAt: null,
            columnHistory: [{ col: "todo", at: now }]
          });
        });
        store.save(true);
        ui.closeModal();
        ui.toast("3 cards de Retrospectiva (Start / Stop / Continue) criados!");
      };

      body.querySelector("#ksGenRetroNote").onclick = () => {
        const label = body.querySelector("#ksRetroLabel").value.trim() || "Retrospectiva";
        proj.notes = proj.notes || [];
        proj.notes.unshift({
          id: "N" + Date.now().toString(36),
          title: label,
          category: "Ata",
          pinned: true,
          updatedAt: todayLocalYMD(),
          content: `<h3>🔁 ${esc(label)}</h3><p><strong>▶ START (Começar):</strong></p><ul><li>...</li></ul><p><strong>⏹ STOP (Parar):</strong></p><ul><li>...</li></ul><p><strong>↻ CONTINUE (Continuar):</strong></p><ul><li>...</li></ul>`
        });
        store.save(true);
        ui.closeModal();
        ui.toast("Ata de Retrospectiva criada em Anotações!");
      };
    }

    if (tab === "exp") {
      body.querySelector("#ksAddExp").onclick = () => {
        const title = body.querySelector("#ksExpTitle").value.trim();
        const metric = body.querySelector("#ksExpMetric").value.trim();
        if (!title) return ui.toast("Informe a hipótese do experimento.");
        ks.experiments.unshift({
          id: "EXP-" + Date.now().toString(36),
          title,
          metric,
          status: "Planejado",
          result: "",
          createdAt: todayLocalYMD()
        });
        syncKanbanSettingsToStore(proj);
        store.save(true, true);
        renderBody(body);
      };
      body.querySelectorAll("[data-exp-st]").forEach(sel => {
        sel.onchange = (e) => {
          ks.experiments[Number(sel.dataset.expSt)].status = e.target.value;
          syncKanbanSettingsToStore(proj);
          store.save(true, true);
        };
      });
      body.querySelectorAll("[data-exp-res]").forEach(btn => {
        btn.onclick = () => {
          const ex = ks.experiments[Number(btn.dataset.expRes)];
          if (!ex) return;
          ui.promptModal("Resultado do Experimento", `Resultado para "${ex.title}"`, ex.result || "Ex: +24% vendas no lote", (val) => {
            ex.result = val;
            syncKanbanSettingsToStore(proj);
            store.save(true, true);
            openKanbanSettingsModal(ui, "exp");
          });
        };
      });
      body.querySelectorAll("[data-exp-del]").forEach(btn => {
        btn.onclick = () => {
          ks.experiments.splice(Number(btn.dataset.expDel), 1);
          syncKanbanSettingsToStore(proj);
          store.save(true, true);
          renderBody(body);
        };
      });
    }

    body.querySelector("#kmDone").onclick = () => {
      syncKanbanSettingsToStore(proj);
      store.save(true, false);
      ui.closeModal();
      ui.toast("Configurações do Kanban salvas e sincronizadas!");
    };
  };

  ui.openModal("⚙ Configurações do Kanban (Sincronizado)", "", renderBody);
}

function getFiltered(proj) {
  const myName = (store.session.name || "").toLowerCase();
  const ownerFilterLc = fOwner.toLowerCase();
  return (proj.tasks || []).filter(t => {
    const phases = getPhases(t);
    if (fPhase && !phases.includes(fPhase)) return false;
    if (fPrio && t.priority !== fPrio) return false;
    if (ownerFilterLc) {
      const owners = getOwners(t).map(o => o.toLowerCase());
      if (!owners.some(o => o === ownerFilterLc || o.includes(ownerFilterLc))) return false;
    }
    if (onlyMine) {
      const owners = getOwners(t).map(o => o.toLowerCase());
      if (!owners.some(o => o === myName || o.includes(myName))) return false;
    }
    if (qSearch) {
      const hay = `${t.id} ${t.title} ${getOwners(t).join(" ")} ${phases.join(" ")} ${(t.tags || []).join(" ")} ${stripTags(t.notes)}`.toLowerCase();
      if (!hay.includes(qSearch.toLowerCase())) return false;
    }
    return true;
  });
}

export function renderTasks(root, ui) {
  lastUiRef = ui;
  const proj = store.getActiveProject();
  if (!proj) return;

  runAutoPromoteCheck(proj);

  const tasks = proj.tasks || [];
  const phases = getProjectPhases(proj);
  const doneCount = tasks.filter(t => t.done || t.status === "done").length;
  const pct = tasks.length ? Math.round((doneCount / tasks.length) * 100) : 0;
  const ks = ensureKanbanSettings(proj);
  const presets = (Array.isArray(ks.kanbanPresets) && ks.kanbanPresets.length) ? ks.kanbanPresets : (store.state.kanbanPresets || []);
  const activePreset = getActiveKanbanPreset();

  root.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi"><div class="kpi-label">Total de Ações</div><div class="kpi-val">${tasks.length}</div><div class="kpi-sub" id="tShownSub"></div></div>
      <div class="kpi"><div class="kpi-label">Concluídas</div><div class="kpi-val c-cyan">${doneCount} (${pct}%)</div><div class="kpi-sub">Progresso do evento</div></div>
      <div class="kpi"><div class="kpi-label">Críticas Pendentes</div><div class="kpi-val c-danger">${tasks.filter(t => t.priority === "Crítica" && !t.done).length}</div><div class="kpi-sub">Prioridade máxima</div></div>
      <div class="kpi"><div class="kpi-label">Em Andamento</div><div class="kpi-val c-purple">${tasks.filter(t => t.status === "doing").length}</div><div class="kpi-sub">No Kanban</div></div>
    </div>

    <div class="toolbar">
      <div class="toolbar-group">
        <div class="seg-control">
          <button class="seg-btn ${viewMode === "list" ? "active" : ""}" id="btnViewList" data-collab-id="tasks-view-list">${svgIcon("list", 13)} Lista (2 Níveis)</button>
          <button class="seg-btn ${viewMode === "kanban" ? "active" : ""}" id="btnViewKanban" data-collab-id="tasks-view-kanban">${svgIcon("kanban", 13)} Kanban</button>
          <button class="seg-btn ${viewMode === "gantt" ? "active" : ""}" id="btnViewGantt" data-collab-id="tasks-view-gantt">${svgIcon("bar-chart", 13)} Timeline / Gantt</button>
        </div>
        <input type="text" id="tSearch" value="${esc(qSearch)}" placeholder="Buscar tarefa, responsável, fase, tag..." style="width:195px;max-width:100%;" data-collab-id="tasks-search">
        <select id="tPhase" style="width:155px;" data-collab-id="tasks-filter-phase">
          <option value="">Todas as Fases</option>
          ${phases.map(p => `<option value="${esc(p)}" ${fPhase === p ? "selected" : ""}>${esc(p)}</option>`).join("")}
        </select>
        <select id="tPrio" style="width:115px;" data-collab-id="tasks-filter-prio">
          <option value="">Prioridade</option>
          ${["Crítica", "Alta", "Média", "Baixa"].map(p => `<option value="${p}" ${fPrio === p ? "selected" : ""}>${p}</option>`).join("")}
        </select>
        <label class="btn btn-sm ${onlyMine ? "btn-neon" : "btn-ghost"}" style="cursor:pointer;">
          <input type="checkbox" id="chkOnlyMine" ${onlyMine ? "checked" : ""} style="display:none;"> ${svgIcon("user", 13)} Minhas
        </label>
        ${fOwner ? `
          <span class="chip chip-cyan" style="padding:4px 9px;gap:6px;">
            ${svgIcon("user", 12)} Responsável: <strong>${esc(fOwner)}</strong>
            <button type="button" class="tag-x" id="btnClearOwnerFilter" title="Limpar filtro de responsável">✕</button>
          </span>
        ` : ""}
      </div>

      <div class="toolbar-group">
        ${viewMode === "kanban" ? `
          <select id="tKanbanPreset" style="width:175px;" title="Preset de colunas do Kanban">
            ${presets.map(p => `<option value="${esc(p.id)}" ${p.id === activePreset.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}
          </select>
        ` : ""}
        <button type="button" class="btn btn-sm ${compactTasksMode ? "btn-neon" : "btn-ghost"}" id="btnTasksCompact" title="Alternar modo compacto">${svgIcon("list", 13)} Compacto</button>
        <button type="button" class="btn btn-sm btn-ghost" id="btnExportTasks" title="Exportar tarefas em CSV ou Markdown Checklist">${svgIcon("download", 13)} Exportar</button>
        <button type="button" class="btn btn-sm ${bulkSelectMode ? "btn-neon" : "btn-ghost"}" id="btnToggleBulkTasks" title="Seleção múltipla para ações em lote">${svgIcon("checklist", 13)} ${bulkSelectMode ? "Sair Lote" : "Selecionar"}</button>
        <button type="button" class="btn btn-sm btn-ghost" id="btnSaveTaskFilter" title="Salvar combinação atual de filtros como atalho rápido">${svgIcon("bookmark", 13)} Salvar Filtro</button>
        <button type="button" class="btn btn-sm btn-ghost" id="btnManagePhases" title="Criar, editar, colorir e reordenar Fases do Projeto">${svgIcon("sliders", 13)} Fases</button>
        <button type="button" class="btn btn-sm" id="btnManageKanban" title="WIP Limits, Auto-Promote, Retrospectiva, Experimentos e Colunas">${svgIcon("settings", 13)} Config. Kanban</button>
      </div>
    </div>

    ${bulkSelectMode ? `
      <div class="bulk-bar-inline" id="taskBulkBar">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong class="mono">${selectedTaskIds.size} selecionada(s)</strong>
          <button type="button" class="micro-btn" id="btnBulkSelAll">Sel. Todas Visíveis</button>
          <button type="button" class="micro-btn" id="btnBulkClear">Limpar</button>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm btn-neon" id="btnBulkDone" ${selectedTaskIds.size ? "" : "disabled"}>${svgIcon("check", 12)} Concluir</button>
          <select id="selBulkPrio" style="width:115px;padding:4px 22px 4px 7px;font-size:11.5px;" ${selectedTaskIds.size ? "" : "disabled"}>
            <option value="">Prioridade...</option>
            ${["Crítica", "Alta", "Média", "Baixa"].map(p => `<option value="${p}">${p}</option>`).join("")}
          </select>
          <select id="selBulkCol" style="width:130px;padding:4px 22px 4px 7px;font-size:11.5px;" ${selectedTaskIds.size ? "" : "disabled"}>
            <option value="">Mover coluna...</option>
            ${activePreset.cols.map(c => `<option value="${esc(c.id)}">${esc(c.label)}</option>`).join("")}
          </select>
          <button type="button" class="btn btn-sm" id="btnBulkOwner" ${selectedTaskIds.size ? "" : "disabled"}>${svgIcon("user", 12)} Responsável</button>
          <button type="button" class="btn btn-sm btn-danger" id="btnBulkTrash" ${selectedTaskIds.size ? "" : "disabled"}>${svgIcon("trash", 12)} Lixeira</button>
        </div>
      </div>
    ` : ""}

    ${Array.isArray(proj.taskSavedFilters) && proj.taskSavedFilters.length ? `
      <div class="saved-filter-bar" id="taskSavedFiltersBar">
        <span style="font-size:11px;color:var(--muted);font-family:var(--font-mono);">${svgIcon("filter", 11)} FILTROS SALVOS:</span>
        ${proj.taskSavedFilters.map(sf => `
          <span class="saved-filter-pill" data-sf-apply="${esc(sf.id)}" title="Aplicar filtro salvo">
            <span>${esc(sf.name)}</span>
            <button type="button" class="sf-del" data-sf-del="${esc(sf.id)}" title="Remover filtro">✕</button>
          </span>
        `).join("")}
      </div>
    ` : ""}

    <div id="tasksViewport" class="${compactTasksMode ? "compact-mode" : ""}"></div>
  `;

  const vp = root.querySelector("#tasksViewport");
  const updateViewport = () => {
    const filtered = getFiltered(proj);
    const sub = root.querySelector("#tShownSub");
    if (sub) sub.textContent = `${filtered.length} exibida(s)`;
    if (viewMode === "list") renderListView(vp, proj, filtered, ui);
    else if (viewMode === "gantt") renderGanttView(vp, proj, filtered, ui);
    else renderKanbanView(vp, proj, filtered, ui);
  };

  root.querySelector("#btnViewList").onclick = () => { viewMode = "list"; renderTasks(root, ui); };
  root.querySelector("#btnViewKanban").onclick = () => { viewMode = "kanban"; renderTasks(root, ui); };
  root.querySelector("#btnViewGantt").onclick = () => { viewMode = "gantt"; renderTasks(root, ui); };
  root.querySelector("#tSearch").oninput = (e) => { qSearch = e.target.value; updateViewport(); };
  root.querySelector("#tPhase").onchange = (e) => { fPhase = e.target.value; updateViewport(); };
  root.querySelector("#tPrio").onchange = (e) => { fPrio = e.target.value; updateViewport(); };
  root.querySelector("#chkOnlyMine").onchange = (e) => { onlyMine = e.target.checked; if (onlyMine) fOwner = ""; renderTasks(root, ui); };

  const clrOwner = root.querySelector("#btnClearOwnerFilter");
  if (clrOwner) clrOwner.onclick = () => { fOwner = ""; renderTasks(root, ui); };

  const kpSel = root.querySelector("#tKanbanPreset");
  if (kpSel) {
    kpSel.onchange = (e) => {
      ks.activeKanbanPresetId = e.target.value;
      store.state.activeKanbanPresetId = e.target.value;
      store.save(true);
    };
  }
  const btnPhases = root.querySelector("#btnManagePhases");
  if (btnPhases) btnPhases.onclick = () => ui.openPhasesManagerModal?.();

  const btnKm = root.querySelector("#btnManageKanban");
  if (btnKm) btnKm.onclick = () => openKanbanSettingsModal(ui, viewMode === "kanban" ? "columns" : "wip");

  const btnCompact = root.querySelector("#btnTasksCompact");
  if (btnCompact) btnCompact.onclick = () => { compactTasksMode = !compactTasksMode; renderTasks(root, ui); };

  const btnExpTasks = root.querySelector("#btnExportTasks");
  if (btnExpTasks) {
    btnExpTasks.onclick = () => {
      const list = getFiltered(proj);
      ui.openModal(`Exportar Tarefas (${list.length})`, `
        <p style="margin:0;color:var(--muted);font-size:13px;">Escolha o formato para exportar as tarefas filtradas:</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px;">
          <button type="button" class="btn btn-neon" id="expTasksCsv">${svgIcon("table", 14)} Planilha (.csv)</button>
          <button type="button" class="btn" id="expTasksMd">${svgIcon("checklist", 14)} Checklist Markdown (.md)</button>
        </div>
      `, (body) => {
        body.querySelector("#expTasksCsv").onclick = () => { ui.closeModal(); exportTasksFile(proj, list, "csv", ui); };
        body.querySelector("#expTasksMd").onclick = () => { ui.closeModal(); exportTasksFile(proj, list, "md", ui); };
      });
    };
  }

  const btnBulkToggle = root.querySelector("#btnToggleBulkTasks");
  if (btnBulkToggle) {
    btnBulkToggle.onclick = () => {
      bulkSelectMode = !bulkSelectMode;
      if (!bulkSelectMode) selectedTaskIds.clear();
      renderTasks(root, ui);
    };
  }
  if (bulkSelectMode) {
    const getSelectedTasks = () => (proj.tasks || []).filter(t => selectedTaskIds.has(t.id));
    root.querySelector("#btnBulkSelAll").onclick = () => {
      getFiltered(proj).forEach(t => selectedTaskIds.add(t.id));
      renderTasks(root, ui);
    };
    root.querySelector("#btnBulkClear").onclick = () => { selectedTaskIds.clear(); renderTasks(root, ui); };
    root.querySelector("#btnBulkDone").onclick = () => {
      const list = getSelectedTasks();
      if (!list.length) return;
      store.pushUndoSnapshot?.(`Concluir ${list.length} tarefas`);
      const now = Date.now();
      list.forEach(t => { t.done = true; t.status = "done"; t.doneAt = now; });
      store.aggregateThroughput();
      selectedTaskIds.clear();
      store.save(true);
      ui.toast(`${list.length} tarefa(s) concluída(s)!`);
    };
    root.querySelector("#selBulkPrio").onchange = (e) => {
      const p = e.target.value;
      const list = getSelectedTasks();
      if (!p || !list.length) return;
      store.pushUndoSnapshot?.(`Alterar prioridade de ${list.length} tarefas`);
      list.forEach(t => { t.priority = p; });
      selectedTaskIds.clear();
      store.save(true);
      ui.toast(`Prioridade atualizada para "${p}" em ${list.length} tarefa(s).`);
    };
    root.querySelector("#selBulkCol").onchange = (e) => {
      const col = e.target.value;
      const list = getSelectedTasks();
      if (!col || !list.length) return;
      store.pushUndoSnapshot?.(`Mover ${list.length} tarefas`);
      const now = Date.now();
      list.forEach(t => {
        t.status = col;
        t.done = col === "done";
        if (t.done) t.doneAt = now;
        t.columnHistory = t.columnHistory || [];
        t.columnHistory.push({ col, at: now });
      });
      if (col === "done") store.aggregateThroughput();
      selectedTaskIds.clear();
      store.save(true);
      ui.toast(`${list.length} tarefa(s) movida(s)!`);
    };
    root.querySelector("#btnBulkOwner").onclick = () => {
      const list = getSelectedTasks();
      if (!list.length) return;
      ui.promptModal("Atribuir Responsável em Lote", "Nome do responsável", store.session.name || "", (ownerName) => {
        store.pushUndoSnapshot?.(`Atribuir ${ownerName} a ${list.length} tarefas`);
        list.forEach(t => {
          const cur = getOwners(t);
          if (!cur.includes(ownerName)) cur.push(ownerName);
          t.owners = cur;
          t.owner = cur.join(", ");
        });
        selectedTaskIds.clear();
        store.save(true);
        ui.toast(`"${ownerName}" atribuído a ${list.length} tarefa(s)!`);
      });
    };
    root.querySelector("#btnBulkTrash").onclick = () => {
      const list = getSelectedTasks();
      if (!list.length) return;
      ui.confirmModal("Mover para Lixeira?", `Mover ${list.length} tarefa(s) selecionada(s) para a Lixeira (30 dias)?`, () => {
        store.pushUndoSnapshot?.(`Excluir ${list.length} tarefas`);
        list.forEach(t => store.moveToTrash?.("tasks", t, `${t.id}: ${t.title}`));
        proj.tasks = (proj.tasks || []).filter(t => !selectedTaskIds.has(t.id));
        selectedTaskIds.clear();
        store.save(true);
        if (ui.toastUndo) ui.toastUndo(`${list.length} tarefa(s) movida(s) para a lixeira.`);
        else ui.toast(`${list.length} tarefa(s) removida(s).`);
      });
    };
  }

  const btnSaveSf = root.querySelector("#btnSaveTaskFilter");
  if (btnSaveSf) {
    btnSaveSf.onclick = () => {
      ui.promptModal("Salvar Filtro de Tarefas", "Nome do filtro rápido", "Ex: Críticas Pendentes / Meu Kanban", (name) => {
        proj.taskSavedFilters = Array.isArray(proj.taskSavedFilters) ? proj.taskSavedFilters : [];
        proj.taskSavedFilters.push({
          id: "tsf-" + Date.now().toString(36),
          name,
          qSearch,
          fPhase,
          fPrio,
          fOwner,
          onlyMine,
          viewMode
        });
        store.save(true);
        ui.toast(`Filtro "${name}" salvo!`);
      });
    };
  }
  root.querySelectorAll("[data-sf-apply]").forEach(pill => {
    pill.onclick = (e) => {
      if (e.target.closest("[data-sf-del]")) return;
      const sf = (proj.taskSavedFilters || []).find(x => x.id === pill.dataset.sfApply);
      if (!sf) return;
      qSearch = sf.qSearch || "";
      fPhase = sf.fPhase || "";
      fPrio = sf.fPrio || "";
      fOwner = sf.fOwner || "";
      onlyMine = Boolean(sf.onlyMine);
      if (sf.viewMode) viewMode = sf.viewMode;
      renderTasks(root, ui);
      ui.toast(`Filtro "${sf.name}" aplicado.`);
    };
  });
  root.querySelectorAll("[data-sf-del]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      proj.taskSavedFilters = (proj.taskSavedFilters || []).filter(x => x.id !== btn.dataset.sfDel);
      store.save(true);
    };
  });

  updateViewport();
  renderTaskDock(ui);
}

function renderListView(container, proj, tasks, ui) {
  if (!tasks.length) {
    container.innerHTML = `<div class="card" style="text-align:center;color:var(--muted);">Nenhuma tarefa cadastrada ou correspondente ao filtro.</div>`;
    return;
  }

  container.innerHTML = tasks.map(t => {
    const subs = t.subtasks || [];
    const owners = getOwners(t);
    const phases = getPhases(t);
    const blockers = getPendingBlockers(proj, t);
    const subHtml = t.expanded ? `
      <div class="subtask-layer-1">
        ${t.notes ? `<div style="font-size:12.5px;color:var(--muted);margin-bottom:8px;line-height:1.5;">${renderRichHtml(t.notes)}</div>` : ""}
        ${subs.map(s1 => {
          const s2s = s1.subtasks || [];
          return `
            <div style="margin-bottom:4px;">
              <div class="sub-row" data-collab-id="sub1-${esc(s1.id)}">
                <button type="button" class="spoiler-btn ${s1.expanded ? "open" : ""}" data-act="toggle-s1" data-tid="${esc(t.id)}" data-s1="${esc(s1.id)}">▸</button>
                <input type="checkbox" ${s1.done ? "checked" : ""} data-act="chk-s1" data-tid="${esc(t.id)}" data-s1="${esc(s1.id)}">
                <span style="flex:1;${s1.done ? "text-decoration:line-through;opacity:0.55;" : ""}">${esc(s1.title)}</span>
                <span class="mono" style="font-size:11px;color:var(--muted);">${s2s.length} sub</span>
                <button type="button" class="micro-btn" data-act="add-s2" data-tid="${esc(t.id)}" data-s1="${esc(s1.id)}">+ Sub-nível 2</button>
                <button type="button" class="icon-btn" style="width:24px;height:24px;font-size:11px;" data-act="del-s1" data-tid="${esc(t.id)}" data-s1="${esc(s1.id)}">✕</button>
              </div>
              ${s1.expanded ? `
                <div class="subtask-layer-2">
                  ${s2s.length ? s2s.map(s2 => `
                    <div class="sub-row" data-collab-id="sub2-${esc(s2.id)}">
                      <input type="checkbox" ${s2.done ? "checked" : ""} data-act="chk-s2" data-tid="${esc(t.id)}" data-s1="${esc(s1.id)}" data-s2="${esc(s2.id)}">
                      <span style="flex:1;font-size:12.5px;${s2.done ? "text-decoration:line-through;opacity:0.55;" : ""}">${esc(s2.title)}</span>
                      <button type="button" class="icon-btn" style="width:22px;height:22px;font-size:10px;" data-act="del-s2" data-tid="${esc(t.id)}" data-s1="${esc(s1.id)}" data-s2="${esc(s2.id)}">✕</button>
                    </div>
                  `).join("") : `<div style="font-size:11.5px;color:var(--muted);padding:3px 4px;">Sem itens no nível 2.</div>`}
                </div>
              ` : ""}
            </div>
          `;
        }).join("")}
        <button type="button" class="btn btn-sm btn-ghost" style="margin-top:6px;" data-act="add-s1" data-tid="${esc(t.id)}">+ Adicionar Sub-tarefa (Nível 1)</button>
      </div>
    ` : "";

    return `
      <div class="task-item ${t.done ? "task-done" : ""}" data-collab-id="task-${esc(t.id)}">
        <div class="task-row">
          ${bulkSelectMode ? `<input type="checkbox" data-act="bulk-t" data-tid="${esc(t.id)}" ${selectedTaskIds.has(t.id) ? "checked" : ""} title="Selecionar para ação em lote">` : ""}
          <button type="button" class="spoiler-btn ${t.expanded ? "open" : ""}" data-act="toggle-t" data-tid="${esc(t.id)}">▸</button>
          <input type="checkbox" ${t.done ? "checked" : ""} data-act="chk-t" data-tid="${esc(t.id)}">
          <span class="mono" style="font-size:11px;color:var(--muted);">${esc(t.id)}</span>
          <span class="task-title" data-act="edit-t" data-tid="${esc(t.id)}" title="Clique para editar">${renderMentionLinks(t.title)}</span>
          ${phases.slice(0, 1).map(ph => `<span class="chip chip-blue">${esc(ph)}</span>`).join("")}
          ${owners.slice(0, 2).map(o => `<span class="chip chip-cyan">${svgIcon("user", 11)} ${esc(o)}</span>`).join("")}
          <span class="chip ${prioClass(t.priority)}">${esc(t.priority)}</span>
          ${blockers.length ? `<span class="task-blocked-badge" title="Bloqueada por: ${esc(blockers.map(b => `${b.id} (${b.title})`).join(", "))}">${svgIcon("lock", 10)} Bloqueada (${blockers.length})</span>` : ""}
          <span class="chip task-sched-chip mono" title="Cronograma da tarefa">${svgIcon("clock", 11)} ${esc(formatTaskSchedule(t))}</span>
          <button type="button" class="task-timer-pill ${activeTimerTaskId === t.id ? "running" : ""}" data-act="timer-t" data-tid="${esc(t.id)}" data-timer-badge="${esc(t.id)}" title="Cronômetro: clique para iniciar/pausar">${svgIcon(activeTimerTaskId === t.id ? "stop" : "play", 10)} <span>${formatTimerSec(t.timeSpentSec || 0)}</span></button>
          ${Number(t.reminderMinutes) > 0 ? `<span class="chip chip-warn" title="Lembrete ativo">${svgIcon("bell", 11)}</span>` : ""}
          ${subs.length ? (() => {
            const sd = subs.filter(x => x.done).length;
            const sp = Math.round((sd / subs.length) * 100);
            return `<span class="subtask-mini-bar" title="Subtarefas: ${sd}/${subs.length} (${sp}%)"><span class="subtask-mini-track"><span class="subtask-mini-fill" style="width:${sp}%;"></span></span><span class="mono" style="font-size:10px;color:var(--muted);">${sd}/${subs.length}</span></span>`;
          })() : ""}
          <button type="button" class="icon-btn" style="width:26px;height:26px;" data-act="dup-t" data-tid="${esc(t.id)}" title="Duplicar tarefa">${svgIcon("duplicate", 13)}</button>
          <button type="button" class="icon-btn" style="width:26px;height:26px;" data-act="edit-t" data-tid="${esc(t.id)}" title="Editar">${svgIcon("edit", 13)}</button>
          <button type="button" class="icon-btn" style="width:26px;height:26px;" data-act="del-t" data-tid="${esc(t.id)}" title="Remover">${svgIcon("trash", 13)}</button>
        </div>
        ${subHtml}
      </div>
    `;
  }).join("");

  container.onclick = (e) => {
    if (e.target.closest(".mention-pill") || e.target.closest(".rt-mention") || e.target.closest(".rt-check-item")) return;
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const act = btn.dataset.act;
    const t = proj.tasks.find(x => x.id === btn.dataset.tid);
    if (!t) return;

    if (act === "bulk-t") {
      if (btn.checked) selectedTaskIds.add(t.id);
      else selectedTaskIds.delete(t.id);
      renderTasks(container.closest(".module-root") || document.getElementById("moduleRoot"), ui);
    } else if (act === "toggle-t") {
      t.expanded = !t.expanded;
      store.save(false, false);
    } else if (act === "timer-t") {
      toggleTaskTimer(t.id);
    } else if (act === "dup-t") {
      duplicateTask(proj, t, ui);
    } else if (act === "edit-t") {
      openTaskModal(t, ui);
    } else if (act === "chk-t") {
      const now = Date.now();
      t.done = btn.checked;
      t.status = t.done ? "done" : "todo";
      t.columnHistory = t.columnHistory || [];
      if (t.done) {
        t.doneAt = now;
        t.columnHistory.push({ col: "done", at: now });
        store.aggregateThroughput();
      } else {
        if (!t.inProgressAt) t.inProgressAt = now;
        t.columnHistory.push({ col: "todo", at: now });
      }
      store.save(true, false);
    } else if (act === "del-t") {
      ui.confirmModal("Remover tarefa?", `Mover "${t.title}" para a Lixeira (30 dias)?`, () => {
        store.pushUndoSnapshot?.(`Excluir tarefa ${t.id}`);
        store.moveToTrash?.("tasks", t, `${t.id}: ${t.title}`);
        proj.tasks = proj.tasks.filter(x => x.id !== t.id);
        store.save(true, false);
        if (ui.toastUndo) ui.toastUndo("Tarefa movida para a lixeira.");
        else ui.toast("Tarefa removida.");
      });
    } else if (act === "add-s1") {
      ui.promptModal("Nova Sub-tarefa (Nível 1)", "Descrição da sub-tarefa", "Ex: Enviar contrato para assinatura", (txt) => {
        t.subtasks = t.subtasks || [];
        t.subtasks.push({ id: `${t.id}-S${Date.now().toString(36)}`, title: txt, done: false, expanded: false, subtasks: [] });
        t.expanded = true;
        store.save(true, false);
        ui.toast("Sub-tarefa adicionada!");
      });
    } else if (act === "toggle-s1") {
      const s1 = (t.subtasks || []).find(x => x.id === btn.dataset.s1);
      if (s1) { s1.expanded = !s1.expanded; store.save(false, false); }
    } else if (act === "chk-s1") {
      const s1 = (t.subtasks || []).find(x => x.id === btn.dataset.s1);
      if (s1) { s1.done = btn.checked; store.save(true, false); }
    } else if (act === "del-s1") {
      t.subtasks = (t.subtasks || []).filter(x => x.id !== btn.dataset.s1);
      store.save(true, false);
    } else if (act === "add-s2") {
      const s1 = (t.subtasks || []).find(x => x.id === btn.dataset.s1);
      if (!s1) return;
      ui.promptModal("Nova Sub-tarefa (Nível 2)", "Item da sub-camada 2", "Ex: Conferir dados bancários", (txt) => {
        s1.subtasks = s1.subtasks || [];
        s1.subtasks.push({ id: `${s1.id}-${Date.now().toString(36)}`, title: txt, done: false });
        s1.expanded = true;
        store.save(true, false);
        ui.toast("Sub-item nível 2 adicionado!");
      });
    } else if (act === "chk-s2") {
      const s1 = (t.subtasks || []).find(x => x.id === btn.dataset.s1);
      const s2 = s1?.subtasks?.find(x => x.id === btn.dataset.s2);
      if (s2) { s2.done = btn.checked; store.save(true, false); }
    } else if (act === "del-s2") {
      const s1 = (t.subtasks || []).find(x => x.id === btn.dataset.s1);
      if (s1) { s1.subtasks = (s1.subtasks || []).filter(x => x.id !== btn.dataset.s2); store.save(true, false); }
    }
  };
}

export function renderKanbanView(container, proj, tasks, ui) {
  const preset = getActiveKanbanPreset();
  const cols = preset.cols;
  const colIds = new Set(cols.map(c => c.id));
  const fallbackColId = cols[0]?.id || "todo";
  const ks = ensureKanbanSettings(proj);
  const wipLimits = ks.wipLimits || { backlog: 0, todo: 5, doing: 3, review: 2, done: 0 };

  container.innerHTML = `
    <div class="kanban-board" style="grid-template-columns:repeat(${cols.length}, minmax(240px, 1fr));">
      ${cols.map(col => {
        const colTasks = tasks.filter(t => {
          const st = t.done ? (colIds.has("done") ? "done" : cols[cols.length - 1].id) : (t.status || fallbackColId);
          return (colIds.has(st) ? st : fallbackColId) === col.id;
        });
        const c1 = col.c1 || "#38bdf8";
        const c2 = col.c2 || "#a855f7";
        const wipLimit = Number(wipLimits[col.id] || 0);
        const wipExceeded = wipLimit > 0 && colTasks.length > wipLimit;
        return `
          <div class="kanban-col" data-col="${esc(col.id)}" data-collab-id="kanban-col-${esc(col.id)}"
               style="border-color:${c1}55;background:linear-gradient(180deg, ${c1}14, ${c2}0a 60%, var(--glass));">
            <div class="kanban-col-head kanban-col-head-grad" style="background:linear-gradient(135deg, ${c1}, ${c2});">
              <span>${esc(col.label)}</span>
              <div style="display:flex;align-items:center;gap:4px;">
                ${wipExceeded
                  ? `<span class="chip" style="background:rgba(239,68,68,0.88);color:#fff;border-color:#fff;" title="WIP excedido (${colTasks.length}/${wipLimit})">${svgIcon("alert", 11)} ${colTasks.length}/${wipLimit}</span>`
                  : `<span class="chip" style="background:rgba(0,0,0,0.32);color:#fff;border-color:rgba(255,255,255,0.28);">${wipLimit > 0 ? `${colTasks.length}/${wipLimit}` : colTasks.length}</span>`}
              </div>
            </div>
            <div class="kanban-cards">
              ${colTasks.map(t => {
                const owners = getOwners(t);
                const phases = getPhases(t);
                const now = Date.now();
                const colKey = t.done ? "done" : (t.status || fallbackColId);
                let days = 0;
                if (t.columnHistory?.length) {
                  const lastMove = t.columnHistory[t.columnHistory.length - 1];
                  if (lastMove.col === colKey && lastMove.at) days = Math.floor((now - lastMove.at) / 86400000);
                } else if (t.inProgressAt && (colKey === "todo" || colKey === "doing")) {
                  days = Math.floor((now - t.inProgressAt) / 86400000);
                } else if (t.createdAt) {
                  days = Math.floor((now - t.createdAt) / 86400000);
                }
                return `
                  <div class="kanban-card" draggable="true" data-tid="${esc(t.id)}" data-collab-id="kcard-${esc(t.id)}">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
                      <div style="display:flex;align-items:center;gap:5px;">
                        ${bulkSelectMode ? `<input type="checkbox" data-kbulk="${esc(t.id)}" ${selectedTaskIds.has(t.id) ? "checked" : ""} title="Selecionar">` : ""}
                        <span class="mono" style="font-size:10.5px;color:var(--muted);">${esc(t.id)}</span>
                      </div>
                      <div style="display:flex;align-items:center;gap:4px;">
                        <span class="chip ${prioClass(t.priority)}">${esc(t.priority)}</span>
                        <button type="button" class="icon-btn" style="width:22px;height:22px;" data-kdup="${esc(t.id)}" title="Duplicar tarefa">${svgIcon("duplicate", 11)}</button>
                        <button type="button" class="icon-btn" style="width:22px;height:22px;" data-kedit="${esc(t.id)}" title="Editar tarefa">${svgIcon("edit", 11)}</button>
                      </div>
                    </div>
                    <div style="font-weight:600;font-size:13px;margin-bottom:8px;">${esc(t.title)}</div>
                    <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px;">
                      ${getPendingBlockers(proj, t).length ? `<span class="task-blocked-badge" style="font-size:9.5px;">${svgIcon("lock", 9)} Bloqueada (${getPendingBlockers(proj, t).length})</span>` : ""}
                      ${phases.slice(0, 2).map(ph => `<span class="chip chip-blue" style="font-size:9.5px;">${esc(ph)}</span>`).join("")}
                      ${owners.map(o => `<span class="chip chip-cyan" style="font-size:9.5px;">${svgIcon("user", 10)} ${esc(o)}</span>`).join("")}
                      ${(t.tags || []).slice(0, 3).map(tg => `<span class="chip chip-purple" style="font-size:9.5px;">#${esc(tg)}</span>`).join("")}
                    </div>
                    ${(t.subtasks || []).length ? (() => {
                      const sd = t.subtasks.filter(x => x.done).length;
                      const sp = Math.round((sd / t.subtasks.length) * 100);
                      return `<div class="subtask-mini-bar" style="width:100%;margin-bottom:6px;" title="Subtarefas: ${sd}/${t.subtasks.length}"><span class="subtask-mini-track"><span class="subtask-mini-fill" style="width:${sp}%;"></span></span><span class="mono" style="font-size:10px;color:var(--muted);">${sd}/${t.subtasks.length}</span></div>`;
                    })() : ""}
                    <div style="font-size:11px;color:var(--muted);display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                      <div style="display:flex;align-items:center;gap:8px;">
                        ${(t.startDate || t.dueDate || t.due) ? `<span>${svgIcon("calendar", 11)} ${esc(formatTaskSchedule(t))}</span>` : ""}
                        ${days > 0 ? `<span style="${days >= 3 ? "color:var(--neg);font-weight:700;" : "color:var(--warn);"}" title="Parado nesta coluna há ${days} dia(s)">${svgIcon("clock", 11)} ${days}d</span>` : ""}
                      </div>
                      <button type="button" class="task-timer-pill ${activeTimerTaskId === t.id ? "running" : ""}" data-ktimer="${esc(t.id)}" data-timer-badge="${esc(t.id)}" title="Cronômetro">${svgIcon(activeTimerTaskId === t.id ? "stop" : "play", 10)} <span>${formatTimerSec(t.timeSpentSec || 0)}</span></button>
                    </div>
                  </div>
                `;
              }).join("")}
            </div>
          </div>
        `;
      }).join("")}
    </div>
  `;

  let draggedId = null;
  container.querySelectorAll("[data-kedit]").forEach(btn => {
    btn.onclick = (e) => { e.stopPropagation(); const t = proj.tasks.find(x => x.id === btn.dataset.kedit); if (t) openTaskModal(t, ui); };
  });
  container.querySelectorAll("[data-kdup]").forEach(btn => {
    btn.onclick = (e) => { e.stopPropagation(); const t = proj.tasks.find(x => x.id === btn.dataset.kdup); if (t) duplicateTask(proj, t, ui); };
  });
  container.querySelectorAll("[data-ktimer]").forEach(btn => {
    btn.onclick = (e) => { e.stopPropagation(); toggleTaskTimer(btn.dataset.ktimer); };
  });
  container.querySelectorAll("[data-kbulk]").forEach(chk => {
    chk.onclick = (e) => {
      e.stopPropagation();
      if (chk.checked) selectedTaskIds.add(chk.dataset.kbulk);
      else selectedTaskIds.delete(chk.dataset.kbulk);
      renderTasks(document.getElementById("moduleRoot"), ui);
    };
  });
  container.querySelectorAll(".kanban-card").forEach(card => {
    card.addEventListener("dragstart", (e) => {
      draggedId = card.dataset.tid;
      e.dataTransfer?.setData("text/plain", draggedId);
      card.style.opacity = "0.5";
    });
    card.addEventListener("dragend", () => { card.style.opacity = "1"; });
    card.addEventListener("dblclick", () => { const t = proj.tasks.find(x => x.id === card.dataset.tid); if (t) openTaskModal(t, ui); });
  });
  container.querySelectorAll(".kanban-col").forEach(col => {
    col.addEventListener("dragover", (e) => { e.preventDefault(); col.classList.add("drag-over"); });
    col.addEventListener("dragleave", () => col.classList.remove("drag-over"));
    col.addEventListener("drop", (e) => {
      e.preventDefault();
      col.classList.remove("drag-over");
      const tid = draggedId || e.dataTransfer?.getData("text/plain");
      if (!tid) return;
      const t = proj.tasks.find(x => x.id === tid);
      if (t) {
        const now = Date.now();
        const newStatus = col.dataset.col;
        const oldStatus = t.status || fallbackColId;
        if (!t.inProgressAt && (newStatus === "todo" || newStatus === "doing")) t.inProgressAt = now;
        if (newStatus === "done") {
          t.doneAt = now;
          t.done = true;
        } else {
          t.done = false;
        }
        t.status = newStatus;
        t.columnHistory = t.columnHistory || [];
        if (oldStatus !== newStatus) t.columnHistory.push({ col: newStatus, at: now });
        if (newStatus === "done") store.aggregateThroughput();
        store.save(true, false);
      }
      draggedId = null;
    });
  });
}

function parseTaskGanttDate(t, fallbackDateStr) {
  const iso = t.dueDate && /^\d{4}-\d{2}-\d{2}/.test(t.dueDate) ? t.dueDate.slice(0, 10) : null;
  if (iso) return new Date(`${iso}T12:00:00`).getTime();
  const base = fallbackDateStr && /^\d{4}-\d{2}-\d{2}/.test(fallbackDateStr)
    ? new Date(`${fallbackDateStr.slice(0, 10)}T12:00:00`).getTime()
    : Date.now() + 30 * 86400000;
  const dMatch = String(t.due || "").match(/^D\s*([+-])\s*(\d+)/i);
  if (dMatch) {
    const sign = dMatch[1] === "-" ? -1 : 1;
    return base + sign * Number(dMatch[2]) * 86400000;
  }
  return base;
}

export function renderGanttView(container, proj, tasks, ui) {
  if (!tasks.length) {
    container.innerHTML = `<div class="card" style="text-align:center;color:var(--muted);">Nenhuma tarefa para exibir na Timeline / Gantt.</div>`;
    return;
  }

  const todayMs = new Date(`${todayLocalYMD()}T12:00:00`).getTime();
  const items = tasks.map(t => {
    const endMs = parseTaskGanttDate(t, proj.date);
    const hasStart = t.startDate && /^\d{4}-\d{2}-\d{2}/.test(t.startDate);
    const startMs = hasStart
      ? Math.min(endMs, new Date(`${t.startDate.slice(0, 10)}T${t.startTime || "09:00"}:00`).getTime())
      : Math.min(endMs - 4 * 86400000, t.createdAt ? Math.min(t.createdAt, endMs - 86400000) : endMs - 4 * 86400000);
    return { task: t, startMs, endMs };
  }).sort((a, b) => a.endMs - b.endMs);

  let minMs = Math.min(todayMs - 3 * 86400000, ...items.map(i => i.startMs));
  let maxMs = Math.max(todayMs + 10 * 86400000, ...items.map(i => i.endMs));
  const spanMs = Math.max(7 * 86400000, maxMs - minMs);

  const fmtShort = (ms) => new Date(ms).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => fmtShort(minMs + spanMs * f));
  const todayPct = Math.max(0, Math.min(100, ((todayMs - minMs) / spanMs) * 100));

  const barBg = (t) => {
    if (t.done || t.status === "done") return "linear-gradient(90deg, #22c55e, #00f0b5)";
    if (t.priority === "Crítica") return "linear-gradient(90deg, #ef4444, #fb7185)";
    if (t.priority === "Alta") return "linear-gradient(90deg, #f59e0b, #fbbf24)";
    if (t.priority === "Média") return "linear-gradient(90deg, #38bdf8, #60a5fa)";
    return "linear-gradient(90deg, #a855f7, #c084fc)";
  };

  container.innerHTML = `
    <div class="gantt-wrap">
      <div class="gantt-inner">
        <div class="gantt-header">
          <span>TAREFA (${items.length})</span>
          <div class="gantt-scale">
            ${ticks.map(tk => `<span>${esc(tk)}</span>`).join("")}
          </div>
        </div>
        ${items.map(({ task: t, startMs, endMs }) => {
          const leftPct = Math.max(0, Math.min(94, ((startMs - minMs) / spanMs) * 100));
          const widthPct = Math.max(4, Math.min(100 - leftPct, ((endMs - startMs) / spanMs) * 100));
          const blockers = getPendingBlockers(proj, t);
          return `
            <div class="gantt-row" data-gantt-tid="${esc(t.id)}">
              <div class="gantt-label">
                <span class="gantt-label-title" title="${esc(t.title)}">
                  <span class="mono" style="color:var(--muted);font-size:10.5px;">${esc(t.id)}</span> ${esc(t.title)}
                </span>
                <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                  <span class="chip ${prioClass(t.priority)}" style="font-size:9.5px;padding:0 6px;">${esc(t.priority)}</span>
                  ${blockers.length ? `<span class="task-blocked-badge" style="font-size:9px;padding:0 5px;">${svgIcon("lock", 9)} Bloq.</span>` : ""}
                </div>
              </div>
              <div class="gantt-track">
                <div class="gantt-today-line" style="left:${todayPct}%;" title="Hoje (${todayLocalYMD()})"></div>
                <div class="gantt-bar" style="left:${leftPct}%;width:${widthPct}%;background:${barBg(t)};" title="${esc(t.title)} • Prazo: ${esc(t.dueDate || t.due || "—")}">
                  ${esc(t.dueDate || t.due || fmtShort(endMs))}
                </div>
              </div>
            </div>
          `;
        }).join("")}
      </div>
    </div>
  `;

  container.querySelectorAll("[data-gantt-tid]").forEach(row => {
    row.onclick = () => {
      const t = proj.tasks.find(x => x.id === row.dataset.ganttTid);
      if (t) openTaskModal(t, ui);
    };
  });
}
