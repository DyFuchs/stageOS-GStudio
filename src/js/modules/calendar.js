import { store } from "../store.js";
import { esc, todayLocalYMD } from "../utils/helpers.js";
import { svgIcon } from "../utils/icons.js";
import { moduleLifecycle } from "../utils/lifecycle.js";
import { mountRichTextEditor, renderRichHtml } from "../utils/richtext.js";
import { openFloatingWindow, closeFloatingWindow } from "../utils/window-manager.js";
import { openTaskModal } from "./tasks.js";
import {
  HOUR_HEIGHT,
  parseHHMM,
  formatHHMM,
  formatDurationLabel,
  computeTimeBlockGeometry,
  layoutOverlappingBlocks,
  computeDropMinutesFromY,
  shiftEventTimePreservingDuration,
  extractTagsFromRichText,
  mergeUniqueTags
} from "../utils/calendar-grid.js";

let calYear = new Date().getFullYear();
let calMonth = new Date().getMonth();
let calViewMode = "month"; // "month" | "week" | "day" | "ros"
let calWeekAnchor = new Date();
let calDayAnchor = new Date();
let rosDateFilter = "";

function fmtDuration(startStr, endStr) {
  const s = parseHHMM(startStr);
  const e = parseHHMM(endStr);
  if (s === null || e === null || e <= s) return "";
  return formatDurationLabel(e - s);
}

function getSundayOfWeek(dateObj) {
  const d = new Date(dateObj);
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - d.getDay());
  return d;
}

function toYMD(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function getKnownProjectTags(proj) {
  const set = new Set();
  const add = (t) => {
    const clean = String(t || "").trim().replace(/^#+/, "");
    if (clean) set.add(clean);
  };
  (proj?.customTags || []).forEach(c => { if ((c?.type || "tag") === "tag") add(c.name); });
  (proj?.tags || []).forEach(t => add(typeof t === "string" ? t : t?.name));
  (proj?.tasks || []).forEach(t => (t.tags || []).forEach(add));
  (proj?.calendar || []).forEach(ev => (ev.tags || []).forEach(add));
  (proj?.notes || []).forEach(n => (n.tags || []).forEach(add));
  (proj?.crm || []).forEach(c => (c.tags || []).forEach(add));
  return Array.from(set).sort((a, b) => a.localeCompare(b, "pt-BR"));
}

function escIcsText(str) {
  return String(str || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n")
    .trim();
}

async function exportCalendarIcs(proj, ui) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//STAGE-OS//Event Ops Calendar//PT",
    "CALSCALE:GREGORIAN",
    `X-WR-CALNAME:${escIcsText(proj.name || "STAGE-OS")}`
  ];
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

  (proj.calendar || []).forEach(ev => {
    if (!ev?.date || !/^\d{4}-\d{2}-\d{2}/.test(ev.date)) return;
    const ymd = ev.date.slice(0, 10).replace(/-/g, "");
    const startMin = parseHHMM(ev.time);
    let dtStart = `DTSTART;VALUE=DATE:${ymd}`;
    let dtEnd = `DTEND;VALUE=DATE:${ymd}`;
    if (startMin !== null) {
      const endMin = parseHHMM(ev.endTime) ?? Math.min(23 * 60 + 59, startMin + 60);
      const sFmt = formatHHMM(startMin).replace(":", "");
      const eFmt = formatHHMM(Math.max(startMin + 15, endMin)).replace(":", "");
      dtStart = `DTSTART:${ymd}T${sFmt}00`;
      dtEnd = `DTEND:${ymd}T${eFmt}00`;
    }
    const allTags = mergeUniqueTags(ev.tags || [], extractTagsFromRichText(ev.notes || ""));
    lines.push(
      "BEGIN:VEVENT",
      `UID:stageos-cal-${ev.id}@stageos.local`,
      `DTSTAMP:${stamp}`,
      dtStart,
      dtEnd,
      `SUMMARY:${escIcsText(ev.title)}`,
      `CATEGORIES:${escIcsText([ev.category || "Evento", ...allTags].join(","))}`,
      `DESCRIPTION:${escIcsText(ev.notes || "")}`,
      "END:VEVENT"
    );
  });

  (proj.tasks || []).forEach(t => {
    const dt = t?.startDate || t?.dueDate;
    if (!dt || !/^\d{4}-\d{2}-\d{2}/.test(dt)) return;
    const ymd = dt.slice(0, 10).replace(/-/g, "");
    const startMin = parseHHMM(t.startTime);
    let dtStart = `DTSTART;VALUE=DATE:${ymd}`;
    let dtEnd = `DTEND;VALUE=DATE:${ymd}`;
    if (startMin !== null) {
      const endMin = parseHHMM(t.endTime) ?? Math.min(23 * 60 + 59, startMin + 60);
      dtStart = `DTSTART:${ymd}T${formatHHMM(startMin).replace(":", "")}00`;
      dtEnd = `DTEND:${ymd}T${formatHHMM(Math.max(startMin + 15, endMin)).replace(":", "")}00`;
    }
    lines.push(
      "BEGIN:VEVENT",
      `UID:stageos-task-${t.id}@stageos.local`,
      `DTSTAMP:${stamp}`,
      dtStart,
      dtEnd,
      `SUMMARY:[Tarefa ${escIcsText(t.id)}] ${escIcsText(t.title)}`,
      `CATEGORIES:Tarefa,${escIcsText(t.priority || "Média")}`,
      `DESCRIPTION:${escIcsText(t.notes || "")}`,
      "END:VEVENT"
    );
  });

  lines.push("END:VCALENDAR");
  const icsText = lines.join("\r\n");
  const filename = `${(proj.name || "STAGEOS").replace(/[^\w\d-]+/g, "_")}_calendario.ics`;

  if (window.electronAPI?.saveTxt) {
    const res = await window.electronAPI.saveTxt({ filename, text: icsText });
    if (res?.ok) ui?.toast?.("Calendário exportado em .ics!");
  } else {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([icsText], { type: "text/calendar;charset=utf-8;" }));
    a.download = filename;
    a.click();
    ui?.toast?.("Calendário exportado em .ics!");
  }
}

export function openNewCalEventModal(ui, presetDate = "", existing = null, presetTime = "") {
  const proj = store.getActiveProject();
  if (!proj) return;
  const uiCtx = ui || window.stageUi;
  const isEdit = Boolean(existing);
  const winId = isEdit ? `cal-${existing.id}` : `cal-new-${Date.now().toString(36)}`;

  let notesHtml = existing?.notes || "";
  let rtEditor = null;
  let tagsState = mergeUniqueTags(existing?.tags || []);
  const knownTags = getKnownProjectTags(proj);

  const defaultStart = existing?.time || presetTime || "18:00";
  const defaultEnd = existing?.endTime || (presetTime ? formatHHMM(Math.min(23 * 60 + 45, (parseHHMM(presetTime) ?? 18 * 60) + 60)) : "19:00");

  openFloatingWindow({
    id: winId,
    kind: "calendar",
    title: isEdit ? `Marco: ${existing.title}` : "Novo Marco no Calendário",
    subtitle: existing?.date || presetDate || proj.date || "",
    icon: "calendar",
    accent: "var(--neon-cyan)",
    width: 580,
    height: 640,
    onClose: () => {
      try { rtEditor?.destroy?.(); } catch (_) {}
      rtEditor = null;
    },
    renderBody: (body, handle) => {
      const remMin = Number(existing?.reminderMinutes ?? 0);
      const projPhases = typeof store.getProjectPhases === "function"
        ? store.getProjectPhases(proj)
        : (proj.phases || []);
      const evColor = existing?.color || "#00f0b5";

      body.innerHTML = `
        <div class="field">
          <label>Título</label>
          <input type="text" id="mCalTitle" value="${esc(existing?.title || "")}" placeholder="Ex: Vistoria Técnica / Passagem de Som">
        </div>
        <div class="task-schedule-card" style="padding:9px 11px;">
          <div class="task-schedule-head">
            <span class="task-schedule-title">${svgIcon("clock", 13)} Data & Horário (define o tamanho no grid 24h)</span>
            <span class="chip chip-cyan mono" id="mCalDurBadge">${esc(fmtDuration(defaultStart, defaultEnd) || "1h")}</span>
          </div>
          <div class="grid-3" style="gap:8px;">
            <div class="field" style="margin:0;"><label>Data</label><input type="date" id="mCalDate" value="${esc(existing?.date || presetDate || proj.date)}"></div>
            <div class="field" style="margin:0;"><label>Início</label><input type="time" id="mCalTime" value="${esc(defaultStart)}"></div>
            <div class="field" style="margin:0;"><label>Término</label><input type="time" id="mCalEndTime" value="${esc(defaultEnd)}"></div>
          </div>
        </div>
        <div class="grid-3">
          <div class="field"><label>Categoria / Palco</label>
            <select id="mCalCat">
              ${["Evento", "Palco Principal", "Técnica", "Prazo Legal", "Marketing", "Reunião", "Logística"].map(c => `<option ${(existing?.category || "Evento") === c ? "selected" : ""}>${c}</option>`).join("")}
            </select>
          </div>
          <div class="field"><label>Fase do Projeto</label>
            <select id="mCalPhase">
              <option value="">Sem fase</option>
              ${projPhases.map(ph => `<option value="${esc(ph.name)}" ${(existing?.phase || "") === ph.name ? "selected" : ""}>${esc(ph.name)}</option>`).join("")}
            </select>
          </div>
          <div class="field"><label>Cor</label>
            <input type="color" id="mCalColor" value="${esc(evColor)}" style="height:36px;padding:2px;">
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label>Tags do Marco (Enter ou vírgula)</label>
            <div class="tag-box" id="mCalTagsBox">
              <span id="mCalTagsChips" style="display:contents;"></span>
              <input type="text" id="mCalTagInp" placeholder="Ex: Som, Palco, VIP...">
            </div>
            ${knownTags.length ? `
              <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:5px;align-items:center;" id="mCalKnownTags">
                <span style="font-size:10.5px;color:var(--muted);">Sugestões:</span>
                ${knownTags.slice(0, 7).map(tg => `<button type="button" class="micro-btn" data-cal-addtag="${esc(tg)}">+ #${esc(tg)}</button>`).join("")}
              </div>
            ` : ""}
          </div>
          <div class="field"><label>Lembrete</label>
            <select id="mCalRem">
              <option value="0" ${remMin === 0 ? "selected" : ""}>Sem lembrete</option>
              <option value="15" ${remMin === 15 ? "selected" : ""}>15 min antes</option>
              <option value="30" ${remMin === 30 ? "selected" : ""}>30 min antes</option>
              <option value="60" ${remMin === 60 ? "selected" : ""}>1 hora antes</option>
              <option value="1440" ${remMin === 1440 ? "selected" : ""}>1 dia antes</option>
            </select>
          </div>
        </div>
        <div class="field">
          <label>Observações / Detalhes (use #tag para vincular automaticamente ao Gerenciador de Tags)</label>
          <div id="mCalNotesMount"></div>
          <div id="mCalInlineTagsBar" class="cal-inline-tags-bar"></div>
        </div>
        <div style="display:flex;justify-content:space-between;gap:8px;margin-top:auto;padding-top:8px;border-top:1px solid var(--border);">
          <div style="display:flex;gap:6px;">
            ${isEdit ? `<button type="button" class="btn btn-danger btn-sm" id="mDelCal">${svgIcon("trash", 13)} Excluir</button>` : ""}
            ${isEdit ? `<button type="button" class="btn btn-ghost btn-sm" id="mDupCal" title="Duplicar evento">${svgIcon("duplicate", 13)} Duplicar</button>` : ""}
          </div>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn btn-ghost btn-sm" id="mCancel">Cancelar</button>
            <button type="button" class="btn btn-neon btn-sm" id="mSaveCal">${isEdit ? "Salvar Alterações" : "Adicionar"}</button>
          </div>
        </div>
      `;

      const titleInp = body.querySelector("#mCalTitle");
      const timeInp = body.querySelector("#mCalTime");
      const endInp = body.querySelector("#mCalEndTime");
      const durBadge = body.querySelector("#mCalDurBadge");
      const tagInp = body.querySelector("#mCalTagInp");
      const tagsChipsHost = body.querySelector("#mCalTagsChips");
      const inlineTagsBar = body.querySelector("#mCalInlineTagsBar");

      const updateDurBadge = () => {
        const d = fmtDuration(timeInp.value, endInp.value);
        durBadge.textContent = d || "1h (padrão)";
      };
      timeInp.onchange = updateDurBadge;
      endInp.onchange = updateDurBadge;

      const renderTagChips = () => {
        tagsChipsHost.innerHTML = tagsState.map((tg, i) => `
          <span class="chip chip-purple">#${esc(tg)} <button type="button" class="tag-x" data-cal-rmtag="${i}" aria-label="Remover tag ${esc(tg)}">✕</button></span>
        `).join("");
        tagsChipsHost.querySelectorAll("[data-cal-rmtag]").forEach(btn => {
          btn.onclick = () => {
            tagsState.splice(Number(btn.dataset.calRmtag), 1);
            renderTagChips();
          };
        });
      };

      const addTagValues = (raw) => {
        const incoming = String(raw || "")
          .split(",")
          .map(s => s.trim().replace(/^#+/, ""))
          .filter(Boolean);
        if (!incoming.length) return;
        tagsState = mergeUniqueTags(tagsState, incoming);
        renderTagChips();
      };

      renderTagChips();

      tagInp.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === ",") {
          e.preventDefault();
          if (tagInp.value.trim()) {
            addTagValues(tagInp.value);
            tagInp.value = "";
          }
        }
      };

      body.querySelectorAll("[data-cal-addtag]").forEach(btn => {
        btn.onclick = () => addTagValues(btn.dataset.calAddtag);
      });

      const refreshInlineTagsBar = () => {
        const detected = extractTagsFromRichText(notesHtml);
        if (!detected.length) {
          inlineTagsBar.innerHTML = "";
          inlineTagsBar.style.display = "none";
          return;
        }
        inlineTagsBar.style.display = "flex";
        inlineTagsBar.innerHTML = `<span style="font-size:10.5px;color:var(--muted);">Tags detectadas na descrição:</span>` +
          detected.map(tg => `<span class="chip chip-purple" style="font-size:10px;padding:1px 6px;">#${esc(tg)}</span>`).join("");
      };

      titleInp.oninput = (e) => {
        const val = e.target.value.trim();
        handle.setTitle(val ? `Marco: ${val}` : (isEdit ? "Editar Marco" : "Novo Marco no Calendário"));
      };

      const notesMount = body.querySelector("#mCalNotesMount");
      rtEditor = mountRichTextEditor(notesMount, {
        value: notesHtml,
        placeholder: "Local, responsáveis, pauta, links, checklist ou @menções / #tags...",
        minHeight: 135,
        collabId: `cal-notes-${existing?.id || "new"}`,
        enableMentions: true,
        onChange: (html) => {
          notesHtml = html;
          refreshInlineTagsBar();
        }
      });
      refreshInlineTagsBar();

      body.querySelector("#mCancel").onclick = () => closeFloatingWindow(winId);
      const delBtn = body.querySelector("#mDelCal");
      if (delBtn) {
        delBtn.onclick = () => {
          uiCtx?.confirmModal("Excluir Marco?", `Mover "${existing.title}" para a Lixeira (30 dias)?`, () => {
            store.pushUndoSnapshot?.(`Excluir marco ${existing.title}`);
            store.moveToTrash?.("calendar", existing, existing.title);
            proj.calendar = (proj.calendar || []).filter(x => x.id !== existing.id);
            closeFloatingWindow(winId);
            store.save(true);
            if (uiCtx?.toastUndo) uiCtx.toastUndo("Marco movido para a lixeira.");
            else uiCtx?.toast("Marco removido.");
          });
        };
      }
      const dupBtn = body.querySelector("#mDupCal");
      if (dupBtn && isEdit) {
        dupBtn.onclick = () => {
          const copy = { ...structuredClone(existing), id: "EV" + Date.now().toString(36), title: `${existing.title} (Cópia)` };
          proj.calendar.push(copy);
          store.save(true);
          uiCtx?.toast("Marco duplicado!");
        };
      }
      body.querySelector("#mSaveCal").onclick = () => {
        if (tagInp.value.trim()) {
          addTagValues(tagInp.value);
          tagInp.value = "";
        }
        const title = titleInp.value.trim();
        const date = body.querySelector("#mCalDate").value;
        if (!title || !date) return uiCtx?.toast("Informe título e data.");
        const finalNotes = rtEditor ? rtEditor.getHtml() : notesHtml;
        const inlineTags = extractTagsFromRichText(finalNotes);
        const startVal = timeInp.value.trim() || "00:00";
        const endVal = endInp.value.trim() || "";
        const data = {
          date,
          time: startVal,
          endTime: endVal,
          title,
          category: body.querySelector("#mCalCat").value,
          phase: body.querySelector("#mCalPhase")?.value || "",
          color: body.querySelector("#mCalColor")?.value || "#00f0b5",
          tags: mergeUniqueTags(tagsState, inlineTags),
          reminderMinutes: Number(body.querySelector("#mCalRem")?.value || 0),
          rosStatus: existing?.rosStatus || "Pendente",
          notes: finalNotes
        };
        store.pushUndoSnapshot?.(isEdit ? `Editar marco ${title}` : `Criar marco ${title}`);
        if (isEdit) Object.assign(existing, data);
        else {
          proj.calendar = proj.calendar || [];
          proj.calendar.push({ id: "EV" + Date.now().toString(36), ...data });
        }
        closeFloatingWindow(winId);
        store.save(true);
        uiCtx?.toast(isEdit ? "Marco atualizado!" : "Marco adicionado ao calendário!");
      };
    }
  });
}

function formatShortBR(ymd) {
  const parts = String(ymd || "").split("-");
  if (parts.length !== 3) return ymd || "";
  return `${parts[2]}/${parts[1]}`;
}

function openDayItemsModal(dt, dayEvs, proj, ui) {
  if (!ui?.openModal) return;
  ui.openModal(`Itens em ${formatShortBR(dt)} (${dt})`, `
    <div style="display:flex;flex-direction:column;gap:8px;">
      ${dayEvs.map(ev => `
        <div class="cal-day-modal-row">
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="chip ${ev.kind === "task" ? "chip-purple" : "chip-cyan"}">${ev.kind === "task" ? "Tarefa" : esc(ev.category || "Marco")}</span>
              ${ev.time ? `<span class="mono" style="font-size:11.5px;color:var(--muted);">${esc(ev.time)}${ev.endTime ? `–${esc(ev.endTime)}` : ""}</span>` : ""}
              <strong style="font-size:13px;">${esc(ev.title)}</strong>
            </div>
          </div>
          <button type="button" class="btn btn-sm" data-day-item-kind="${esc(ev.kind)}" data-day-item-id="${esc(ev.id)}">
            ${svgIcon("edit", 12)} Editar
          </button>
        </div>
      `).join("")}
      <div style="display:flex;justify-content:flex-end;gap:8px;padding-top:8px;border-top:1px solid var(--border);">
        <button type="button" class="btn btn-sm btn-neon" id="btnDayModalAdd">${svgIcon("plus", 13)} Novo Marco nesta Data</button>
      </div>
    </div>
  `, (body) => {
    body.querySelectorAll("[data-day-item-id]").forEach(btn => {
      btn.onclick = () => {
        const kind = btn.dataset.dayItemKind;
        const id = btn.dataset.dayItemId;
        ui.closeModal();
        if (kind === "task") {
          const task = (proj.tasks || []).find(x => x.id === id);
          if (task) openTaskModal(task, ui);
        } else {
          const ev = (proj.calendar || []).find(x => x.id === id);
          if (ev) openNewCalEventModal(ui, ev.date, ev);
        }
      };
    });
    const addBtn = body.querySelector("#btnDayModalAdd");
    if (addBtn) {
      addBtn.onclick = () => {
        ui.closeModal();
        openNewCalEventModal(ui, dt);
      };
    }
  });
}

function buildDayEventsMap(proj) {
  const evMap = new Map();
  const pushEv = (dt, ev) => {
    if (!dt) return;
    if (!evMap.has(dt)) evMap.set(dt, []);
    evMap.get(dt).push(ev);
  };

  (proj.calendar || []).forEach(e => {
    pushEv(e.date, { ...e, kind: "cal" });
  });

  (proj.tasks || []).forEach(t => {
    const dt = (t.startDate && /^\d{4}-\d{2}-\d{2}/.test(t.startDate))
      ? t.startDate.slice(0, 10)
      : (t.dueDate && /^\d{4}-\d{2}-\d{2}/.test(t.dueDate) ? t.dueDate.slice(0, 10) : "");
    if (!dt) return;
    const startTime = parseHHMM(t.startTime) !== null ? t.startTime.slice(0, 5) : "";
    const endTime = parseHHMM(t.endTime) !== null ? t.endTime.slice(0, 5) : "";
    pushEv(dt, {
      id: t.id,
      title: t.title,
      time: startTime || (endTime ? formatHHMM(Math.max(0, parseHHMM(endTime) - 60)) : ""),
      endTime: endTime || "",
      hasExplicitTime: Boolean(startTime || endTime),
      category: t.priority || "Tarefa",
      color: "#a855f7",
      tags: t.tags || [],
      kind: "task"
    });
  });

  return evMap;
}

function render24hScheduleGrid({ days, evMap, todayStr, dowNames, isSingleDay }) {
  const hours = Array.from({ length: 24 }, (_, h) => h);
  const gridHeight = 24 * HOUR_HEIGHT;
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const nowTop = (nowMin / 60) * HOUR_HEIGHT;

  // Determine whether any visible day has untimed (all-day) items
  const allDayByDate = new Map();
  let anyAllDay = false;
  for (const d of days) {
    const dt = toYMD(d);
    const items = evMap.get(dt) || [];
    const untimed = items.filter(ev => {
      if (ev.kind === "task" && !ev.hasExplicitTime) return true;
      return parseHHMM(ev.time) === null;
    });
    if (untimed.length) anyAllDay = true;
    allDayByDate.set(dt, untimed);
  }

  return `
    <div class="cal-24h-wrap ${isSingleDay ? "is-day" : "is-week"}" data-cal-hour-height="${HOUR_HEIGHT}">
      <!-- Sticky Day Headers -->
      <div class="cal-24h-head-row" style="grid-template-columns:56px repeat(${days.length}, minmax(${isSingleDay ? "260px" : "130px"}, 1fr));">
        <div class="cal-24h-corner mono">24h</div>
        ${days.map(d => {
          const dt = toYMD(d);
          const dayEvs = evMap.get(dt) || [];
          const dowLabel = dowNames[d.getDay()];
          const isToday = dt === todayStr;
          return `
            <div class="cal-24h-day-head ${isToday ? "today" : ""}" data-calday-head="${dt}">
              <div class="cal-24h-day-title">
                <span class="cal-24h-dow">${dowLabel}</span>
                <strong class="mono cal-24h-date ${isToday ? "is-today" : ""}">${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}</strong>
              </div>
              <div class="cal-cell-actions">
                ${dayEvs.length ? `
                  <button type="button" class="cal-corner-btn" data-cal-edit-day="${dt}" title="Editar itens de ${formatShortBR(dt)}" aria-label="Editar itens de ${formatShortBR(dt)}">
                    ${svgIcon("edit", 11)}
                  </button>
                ` : ""}
                <button type="button" class="cal-corner-btn cal-corner-add" data-cal-add="${dt}" title="Adicionar marco em ${formatShortBR(dt)}" aria-label="Adicionar marco em ${formatShortBR(dt)}">
                  ${svgIcon("plus", 11)}
                </button>
              </div>
            </div>
          `;
        }).join("")}
      </div>

      ${anyAllDay ? `
        <div class="cal-24h-allday-row" style="grid-template-columns:56px repeat(${days.length}, minmax(${isSingleDay ? "260px" : "130px"}, 1fr));">
          <div class="cal-24h-allday-lbl">Dia todo</div>
          ${days.map(d => {
            const dt = toYMD(d);
            const untimed = allDayByDate.get(dt) || [];
            return `
              <div class="cal-24h-allday-cell" data-calday="${dt}">
                ${untimed.map(ev => {
                  const editAttr = ev.kind === "cal" ? `data-caledit="${esc(ev.id)}"` : `data-caltask="${esc(ev.id)}"`;
                  return `
                    <div class="cal-ev ${ev.kind === "task" ? "task" : ""}" draggable="true"
                      data-drag-kind="${esc(ev.kind)}" data-drag-id="${esc(ev.id)}" data-drag-date="${esc(dt)}" data-drag-start="" data-drag-end=""
                      ${editAttr} title="Arraste para um horário no grid 24h ou clique para editar">
                      <span class="cal-ev-text">${esc(ev.title)}</span>
                      <button type="button" class="cal-ev-edit-btn" ${editAttr} aria-label="Editar ${esc(ev.title)}">${svgIcon("edit", 10)}</button>
                    </div>
                  `;
                }).join("")}
              </div>
            `;
          }).join("")}
        </div>
      ` : ""}

      <!-- Scrollable 24-hour vertical grid -->
      <div class="cal-timegrid-scroll" id="calTimegridScroll">
        <div class="cal-24h-body-grid" style="grid-template-columns:56px repeat(${days.length}, minmax(${isSingleDay ? "260px" : "130px"}, 1fr));height:${gridHeight}px;">
          <!-- Left 00:00–23:00 hour axis -->
          <div class="cal-24h-axis" style="height:${gridHeight}px;">
            ${hours.map(h => `
              <div class="cal-24h-axis-slot mono" style="height:${HOUR_HEIGHT}px;">
                <span>${String(h).padStart(2, "0")}:00</span>
              </div>
            `).join("")}
          </div>

          <!-- Day 24h Columns -->
          ${days.map(d => {
            const dt = toYMD(d);
            const isToday = dt === todayStr;
            const rawTimed = (evMap.get(dt) || [])
              .filter(ev => !(ev.kind === "task" && !ev.hasExplicitTime) && parseHHMM(ev.time) !== null)
              .map(ev => {
                const geom = computeTimeBlockGeometry({
                  startTime: ev.time,
                  endTime: ev.endTime,
                  hourHeight: HOUR_HEIGHT,
                  defaultDurationMin: 60,
                  minHeightPx: 26
                });
                return geom ? { ...ev, ...geom } : null;
              })
              .filter(Boolean);

            const positioned = layoutOverlappingBlocks(rawTimed);

            return `
              <div class="cal-timegrid-col ${isToday ? "today" : ""}" data-calday="${dt}" data-cal-timegrid="${dt}" data-collab-id="cal-${dt}" style="height:${gridHeight}px;">
                ${hours.map(h => `<div class="cal-24h-hour-line" style="top:${h * HOUR_HEIGHT}px;height:${HOUR_HEIGHT}px;" aria-hidden="true"></div>`).join("")}
                ${isToday ? `<div class="cal-now-line" style="top:${nowTop}px;" title="Agora (${formatHHMM(nowMin)})" aria-hidden="true"></div>` : ""}
                ${positioned.map(ev => {
                  const widthPct = 100 / ev.colCount;
                  const leftPct = ev.colIndex * widthPct;
                  const accent = ev.color || (ev.kind === "task" ? "#a855f7" : "#00f0b5");
                  const editAttr = ev.kind === "cal" ? `data-caledit="${esc(ev.id)}"` : `data-caltask="${esc(ev.id)}"`;
                  const endLabel = ev.endTime || formatHHMM(ev.endMin);
                  const durLbl = formatDurationLabel(ev.durationMin);
                  const isCompact = ev.heightPx < 44;
                  const blockTags = mergeUniqueTags(ev.tags || [], extractTagsFromRichText(ev.notes || ""));
                  return `
                    <div class="cal-time-block ${ev.kind === "task" ? "is-task" : ""} ${isCompact ? "is-compact" : ""}"
                      draggable="true"
                      data-drag-kind="${esc(ev.kind)}"
                      data-drag-id="${esc(ev.id)}"
                      data-drag-date="${esc(dt)}"
                      data-drag-start="${esc(ev.time || "")}"
                      data-drag-end="${esc(ev.endTime || "")}"
                      data-drag-duration="${ev.durationMin}"
                      ${editAttr}
                      style="top:${ev.topPx}px;height:${ev.heightPx}px;left:calc(${leftPct}% + 2px);width:calc(${widthPct}% - 4px);border-left-color:${esc(accent)};background:${esc(accent)}26;"
                      title="${esc(ev.title)} (${esc(ev.time)}–${esc(endLabel)} • ${esc(durLbl)}) — Arraste para reagendar dia/horário">
                      <div class="cal-time-block-head">
                        <span class="cal-time-block-range mono">${esc(ev.time)}–${esc(endLabel)}</span>
                        ${!isCompact && durLbl ? `<span class="cal-time-block-dur mono">${esc(durLbl)}</span>` : ""}
                        <button type="button" class="cal-ev-edit-btn" ${editAttr} aria-label="Editar ${esc(ev.title)}" title="Editar">${svgIcon("edit", 10)}</button>
                      </div>
                      <div class="cal-time-block-title">${esc(ev.title)}</div>
                      ${ev.heightPx >= 68 && blockTags.length ? `
                        <div class="cal-time-block-tags">
                          ${blockTags.slice(0, 3).map(tg => `<span class="cal-mini-tag">#${esc(tg)}</span>`).join("")}
                        </div>
                      ` : ""}
                      <div class="cal-time-resize" data-resize-kind="${esc(ev.kind)}" data-resize-id="${esc(ev.id)}" data-resize-date="${esc(dt)}" data-resize-start="${ev.startMin}" title="Arraste a borda inferior para ajustar a duração"></div>
                    </div>
                  `;
                }).join("")}
              </div>
            `;
          }).join("")}
        </div>
      </div>
    </div>
  `;
}

export function renderCalendar(root, ui) {
  const proj = store.getActiveProject();
  if (!proj) return;
  const firstDay = new Date(calYear, calMonth, 1);
  const startDow = firstDay.getDay();
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
  const monthLabel = firstDay.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  const todayStr = todayLocalYMD();
  const evMap = buildDayEventsMap(proj);

  const renderEventPill = (ev, dt) => {
    const customStyle = ev.color
      ? `style="border-left-color:${esc(ev.color)};background:${esc(ev.color)}24;"`
      : "";
    const editAttr = ev.kind === "cal"
      ? `data-caledit="${esc(ev.id)}"`
      : `data-caltask="${esc(ev.id)}"`;
    return `
      <div class="cal-ev ${ev.kind === "task" ? "task" : ""}"
        draggable="true"
        data-drag-kind="${esc(ev.kind)}"
        data-drag-id="${esc(ev.id)}"
        data-drag-date="${esc(dt)}"
        data-drag-start="${esc(ev.time || "")}"
        data-drag-end="${esc(ev.endTime || "")}"
        ${editAttr}
        ${customStyle}
        title="Arraste para mover de dia ou clique para editar: ${esc(ev.title)}">
        <span class="cal-ev-text">${ev.time ? `<span class="cal-ev-time mono">${esc(ev.time)}</span> ` : ""}${esc(ev.title)}</span>
        <button type="button" class="cal-ev-edit-btn" ${editAttr} aria-label="Editar ${esc(ev.title)}" title="Editar item / data">
          ${svgIcon("edit", 10)}
        </button>
      </div>
    `;
  };

  const cells = [];
  for (let i = 0; i < startDow; i++) {
    cells.push(`<div class="cal-cell cal-cell-pad" aria-hidden="true"></div>`);
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const dt = `${calYear}-${String(calMonth + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const dayEvs = evMap.get(dt) || [];
    const isEventDay = proj.date && proj.date === dt;
    cells.push(`
      <div class="cal-cell ${dt === todayStr ? "today" : ""} ${isEventDay ? "event-day" : ""}" data-calday="${dt}" data-collab-id="cal-${dt}">
        <div class="cal-cell-head">
          <span class="cal-num ${dt === todayStr ? "is-today" : ""}">${d}</span>
          <div class="cal-cell-actions">
            ${dayEvs.length ? `
              <button type="button" class="cal-corner-btn" data-cal-edit-day="${dt}" title="Editar itens de ${formatShortBR(dt)}" aria-label="Editar itens do dia ${d}">
                ${svgIcon("edit", 11)}
              </button>
            ` : ""}
            <button type="button" class="cal-corner-btn cal-corner-add" data-cal-add="${dt}" title="Adicionar marco em ${formatShortBR(dt)}" aria-label="Adicionar marco no dia ${d}">
              ${svgIcon("plus", 11)}
            </button>
          </div>
        </div>
        <div class="cal-cell-events">
          ${dayEvs.slice(0, 3).map(ev => renderEventPill(ev, dt)).join("")}
          ${dayEvs.length > 3 ? `<button type="button" class="cal-more-btn" data-cal-edit-day="${dt}">+${dayEvs.length - 3} mais</button>` : ""}
        </div>
      </div>
    `);
  }
  const trailingPads = (7 - ((startDow + daysInMonth) % 7)) % 7;
  for (let i = 0; i < trailingPads; i++) {
    cells.push(`<div class="cal-cell cal-cell-pad" aria-hidden="true"></div>`);
  }

  const weekStart = getSundayOfWeek(calWeekAnchor);
  const weekDays = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(weekStart);
    d.setDate(weekStart.getDate() + i);
    return d;
  });
  const weekLabel = `${weekDays[0].toLocaleDateString("pt-BR", { day: "2-digit", month: "short" })} – ${weekDays[6].toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" })}`;
  const dayDate = new Date(calDayAnchor);
  dayDate.setHours(12, 0, 0, 0);
  const dayLabel = dayDate.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long", year: "numeric" });
  const dowNames = ["DOM", "SEG", "TER", "QUA", "QUI", "SEX", "SÁB"];

  const rosDates = [...new Set((proj.calendar || []).map(e => e.date).filter(Boolean))].sort();
  if (!rosDateFilter || (rosDates.length && !rosDates.includes(rosDateFilter))) {
    rosDateFilter = rosDates.includes(proj.date) ? proj.date : (rosDates[0] || proj.date || todayStr);
  }
  const rosEvents = (proj.calendar || [])
    .filter(e => !rosDateFilter || e.date === rosDateFilter)
    .sort((a, b) => String(a.time || "00:00").localeCompare(String(b.time || "00:00")));

  const periodLabel = calViewMode === "week" ? weekLabel : calViewMode === "day" ? dayLabel : monthLabel;

  root.innerHTML = `
    <div class="card cal-main-card">
      <div class="toolbar cal-toolbar">
        <div class="toolbar-group">
          <div class="seg-control">
            <button type="button" class="seg-btn ${calViewMode === "month" ? "active" : ""}" id="calModeMonth">${svgIcon("calendar", 13)} Mensal</button>
            <button type="button" class="seg-btn ${calViewMode === "week" ? "active" : ""}" id="calModeWeek">${svgIcon("grid", 13)} Semanal (24h)</button>
            <button type="button" class="seg-btn ${calViewMode === "day" ? "active" : ""}" id="calModeDay">${svgIcon("list", 13)} Diário (24h)</button>
            <button type="button" class="seg-btn ${calViewMode === "ros" ? "active" : ""}" id="calModeRos">${svgIcon("clock", 13)} Run-of-Show</button>
          </div>
          ${calViewMode !== "ros" ? `
            <div class="cal-nav-group">
              <button type="button" class="btn btn-sm" id="calPrev" aria-label="Anterior">${svgIcon("chevron-left", 14)}</button>
              <strong class="cal-period-label">${esc(periodLabel)}</strong>
              <button type="button" class="btn btn-sm" id="calNext" aria-label="Próximo">${svgIcon("chevron-right", 14)}</button>
              <button type="button" class="btn btn-sm btn-ghost" id="calToday">Hoje</button>
            </div>
          ` : `
            <select id="rosDateSel" style="width:165px;">
              ${rosDates.length ? rosDates.map(dt => `<option value="${esc(dt)}" ${dt === rosDateFilter ? "selected" : ""}>${esc(dt)}</option>`).join("") : `<option value="${esc(rosDateFilter)}">${esc(rosDateFilter)}</option>`}
              <option value="__ALL__" ${rosDateFilter === "__ALL__" ? "selected" : ""}>Todas as Datas</option>
            </select>
            <button type="button" class="btn btn-sm btn-neon" id="rosExportPdf">${svgIcon("printer", 13)} Roteiro PDF</button>
          `}
        </div>
        <div class="toolbar-group">
          <button type="button" class="btn btn-sm btn-neon" id="calAddTopBtn">${svgIcon("plus", 13)} Novo Marco</button>
          <button type="button" class="btn btn-sm" id="calExportIcs" title="Exportar eventos e prazos em formato iCalendar (.ics)">${svgIcon("download", 13)} .ics</button>
          <span class="chip chip-cyan">Evento: ${esc(proj.date)}</span>
        </div>
      </div>

      ${calViewMode !== "ros" ? `
        <div class="cal-hint-bar">
          <span>${calViewMode === "week" || calViewMode === "day"
            ? "Arraste os blocos para reorganizar <strong>dia e horário</strong> no grid 24h (ou puxe a borda inferior para ajustar a duração). Use <strong>+</strong> / <strong>✎</strong> no topo para criar ou editar."
            : "Use os botões <strong>+</strong> / <strong>✎</strong> no canto de cada dia para inserir ou editar datas. Arraste itens marcados para reagendar."}</span>
          <div class="cal-legend">
            <span><i class="cal-legend-dot cal-dot-ev"></i> Marco</span>
            <span><i class="cal-legend-dot cal-dot-task"></i> Tarefa</span>
          </div>
        </div>
      ` : ""}

      <div class="table-scroll-wrap" style="border:none;background:transparent;">
        ${calViewMode === "ros" ? `
          <div class="ros-timeline">
            ${(rosDateFilter === "__ALL__" ? [...(proj.calendar || [])].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`)) : rosEvents).map(ev => {
              const st = ev.rosStatus || "Pendente";
              const dur = fmtDuration(ev.time, ev.endTime);
              const cls = st === "No Ar" ? "ros-live" : st === "Concluído" ? "ros-done" : "";
              const chipCls = st === "No Ar" ? "chip-cyan" : st === "Concluído" ? "chip-blue" : "chip-warn";
              return `
                <div class="ros-item ${cls}">
                  <div style="display:flex;align-items:center;gap:10px;flex:1;min-width:200px;flex-wrap:wrap;">
                    <span class="mono" style="font-weight:700;font-size:13px;color:var(--neon-cyan);min-width:95px;">
                      ${esc(ev.time || "00:00")}${ev.endTime ? ` – ${esc(ev.endTime)}` : ""}
                    </span>
                    ${dur ? `<span class="chip">${esc(dur)}</span>` : ""}
                    <span class="chip chip-purple">${esc(ev.category || "Evento")}</span>
                    <strong style="font-size:13.5px;">${esc(ev.title)}</strong>
                  </div>
                  <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                    <button type="button" class="chip ${chipCls}" style="cursor:pointer;" data-ros-cycle="${esc(ev.id)}" title="Clique para alternar status (Pendente → No Ar → Concluído)">${esc(st)}</button>
                    <button type="button" class="icon-btn" style="width:26px;height:26px;" data-evedit="${esc(ev.id)}" title="Editar">${svgIcon("edit", 12)}</button>
                  </div>
                </div>
              `;
            }).join("") || `<div style="color:var(--muted);padding:22px;text-align:center;">Nenhum item no Run-of-Show para esta data. Clique em "+ Novo Marco" para montar o roteiro.</div>`}
          </div>
        ` : calViewMode === "week" ? render24hScheduleGrid({
          days: weekDays,
          evMap,
          todayStr,
          dowNames,
          isSingleDay: false
        }) : calViewMode === "day" ? render24hScheduleGrid({
          days: [dayDate],
          evMap,
          todayStr,
          dowNames,
          isSingleDay: true
        }) : `
          <div class="cal-grid" style="min-width:600px;">
            ${dowNames.map(d => `<div class="cal-dow">${d}</div>`).join("")}
            ${cells.join("")}
          </div>
        `}
      </div>
    </div>

    <div class="card">
      <h3>
        <span style="display:inline-flex;align-items:center;gap:7px;">${svgIcon("pin", 15)} Marcos Cadastrados (${(proj.calendar || []).length})</span>
      </h3>
      <div class="cal-milestones-list">
        ${(proj.calendar || []).map(e => {
          const allEvTags = mergeUniqueTags(e.tags || [], extractTagsFromRichText(e.notes || ""));
          const dur = fmtDuration(e.time, e.endTime);
          return `
            <div class="cal-milestone-row" data-collab-id="calev-${esc(e.id)}">
              <div style="flex:1;min-width:200px;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <span class="chip chip-cyan mono">${esc(e.date)} ${esc(e.time || "")}${e.endTime ? `–${esc(e.endTime)}` : ""}</span>
                  ${dur ? `<span class="chip mono" style="font-size:10.5px;">${esc(dur)}</span>` : ""}
                  <span class="chip">${esc(e.category || "Evento")}</span>
                  ${e.phase ? `<span class="chip chip-blue">${esc(e.phase)}</span>` : ""}
                  ${Number(e.reminderMinutes) > 0 ? `<span class="chip chip-warn" title="Lembrete ativo">${svgIcon("bell", 11)} ${e.reminderMinutes >= 60 ? `${Math.round(e.reminderMinutes / 60)}h` : `${e.reminderMinutes}m`}</span>` : ""}
                  <strong style="margin-left:4px;font-size:13.5px;">${esc(e.title)}</strong>
                </div>
                ${allEvTags.length ? `
                  <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:6px;">
                    ${allEvTags.map(tg => `<span class="chip chip-purple" style="font-size:10.5px;">#${esc(tg)}</span>`).join("")}
                  </div>
                ` : ""}
                ${e.notes ? `<div style="font-size:12px;color:var(--muted);margin-top:6px;">${renderRichHtml(e.notes)}</div>` : ""}
              </div>
              <div style="display:flex;gap:5px;flex-shrink:0;">
                <button type="button" class="icon-btn" style="width:28px;height:28px;" data-evdup="${esc(e.id)}" title="Duplicar">${svgIcon("duplicate", 13)}</button>
                <button type="button" class="icon-btn" style="width:28px;height:28px;" data-evedit="${esc(e.id)}" title="Editar">${svgIcon("edit", 13)}</button>
                <button type="button" class="icon-btn" style="width:28px;height:28px;" data-evdel="${esc(e.id)}" title="Excluir">${svgIcon("trash", 13)}</button>
              </div>
            </div>
          `;
        }).join("") || `<div style="color:var(--muted);font-size:12.5px;padding:8px 0;">Nenhum marco cadastrado ainda. Use o botão <strong>+</strong> no canto de qualquer dia para criar um marco.</div>`}
      </div>
    </div>
  `;

  // Auto-scroll 24h grid to earliest visible timed event (minus 1h) or 07:00
  const scrollWrap = root.querySelector("#calTimegridScroll");
  if (scrollWrap) {
    const visibleDates = calViewMode === "day" ? [toYMD(dayDate)] : weekDays.map(toYMD);
    let earliestMin = null;
    for (const dt of visibleDates) {
      for (const ev of (evMap.get(dt) || [])) {
        if (ev.kind === "task" && !ev.hasExplicitTime) continue;
        const m = parseHHMM(ev.time);
        if (m !== null && (earliestMin === null || m < earliestMin)) earliestMin = m;
      }
    }
    const targetHour = earliestMin !== null ? Math.max(0, Math.floor(earliestMin / 60) - 1) : 7;
    scrollWrap.scrollTop = targetHour * HOUR_HEIGHT;
  }

  root.querySelector("#calModeMonth").onclick = () => { calViewMode = "month"; renderCalendar(root, ui); };
  root.querySelector("#calModeWeek").onclick = () => { calViewMode = "week"; renderCalendar(root, ui); };
  root.querySelector("#calModeDay").onclick = () => { calViewMode = "day"; renderCalendar(root, ui); };
  root.querySelector("#calModeRos").onclick = () => { calViewMode = "ros"; renderCalendar(root, ui); };
  root.querySelector("#calExportIcs").onclick = () => exportCalendarIcs(proj, ui);
  root.querySelector("#calAddTopBtn").onclick = () => openNewCalEventModal(ui, calViewMode === "day" ? toYMD(dayDate) : (proj.date || todayStr));

  const rosDateSel = root.querySelector("#rosDateSel");
  if (rosDateSel) rosDateSel.onchange = (e) => { rosDateFilter = e.target.value; renderCalendar(root, ui); };
  const rosPdfBtn = root.querySelector("#rosExportPdf");
  if (rosPdfBtn) {
    rosPdfBtn.onclick = () => {
      const list = rosDateFilter === "__ALL__"
        ? [...(proj.calendar || [])].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`))
        : rosEvents;
      const html = `
        <h1>${esc(proj.name)} — Run-of-Show / Roteiro</h1>
        <p class="meta">Data: ${esc(rosDateFilter === "__ALL__" ? "Todas as datas" : rosDateFilter)} • Gerado em ${new Date().toLocaleString("pt-BR")}</p>
        <table><thead><tr><th>Horário</th><th>Duração</th><th>Categoria / Palco</th><th>Atividade / Atração</th><th>Status</th></tr></thead><tbody>
          ${list.map(e => `<tr><td>${esc(e.time || "00:00")}${e.endTime ? ` – ${esc(e.endTime)}` : ""}</td><td>${esc(fmtDuration(e.time, e.endTime) || "—")}</td><td>${esc(e.category || "Evento")}</td><td>${esc(e.title)}</td><td>${esc(e.rosStatus || "Pendente")}</td></tr>`).join("") || `<tr><td colspan="5">Sem itens cadastrados.</td></tr>`}
        </tbody></table>
      `;
      ui?.exportReportPdf?.(`RunOfShow_${proj.name}`, html);
    };
  }
  root.querySelectorAll("[data-ros-cycle]").forEach(btn => {
    btn.onclick = () => {
      const ev = (proj.calendar || []).find(x => x.id === btn.dataset.rosCycle);
      if (!ev) return;
      const order = ["Pendente", "No Ar", "Concluído"];
      const next = order[(order.indexOf(ev.rosStatus || "Pendente") + 1) % order.length];
      ev.rosStatus = next;
      store.save(true);
      renderCalendar(root, ui);
    };
  });

  const prevBtn = root.querySelector("#calPrev");
  if (prevBtn) prevBtn.onclick = () => {
    if (calViewMode === "week") {
      calWeekAnchor = new Date(calWeekAnchor.getTime() - 7 * 86400000);
    } else if (calViewMode === "day") {
      calDayAnchor = new Date(calDayAnchor.getTime() - 86400000);
      calWeekAnchor = new Date(calDayAnchor);
    } else {
      calMonth--; if (calMonth < 0) { calMonth = 11; calYear--; }
    }
    renderCalendar(root, ui);
  };
  const nextBtn = root.querySelector("#calNext");
  if (nextBtn) nextBtn.onclick = () => {
    if (calViewMode === "week") {
      calWeekAnchor = new Date(calWeekAnchor.getTime() + 7 * 86400000);
    } else if (calViewMode === "day") {
      calDayAnchor = new Date(calDayAnchor.getTime() + 86400000);
      calWeekAnchor = new Date(calDayAnchor);
    } else {
      calMonth++; if (calMonth > 11) { calMonth = 0; calYear++; }
    }
    renderCalendar(root, ui);
  };
  const todayBtn = root.querySelector("#calToday");
  if (todayBtn) todayBtn.onclick = () => {
    const n = new Date();
    calYear = n.getFullYear();
    calMonth = n.getMonth();
    calWeekAnchor = new Date(n);
    calDayAnchor = new Date(n);
    renderCalendar(root, ui);
  };

  // Dedicated corner "+" buttons insert a new calendar milestone for that date
  root.querySelectorAll("[data-cal-add]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      openNewCalEventModal(ui, btn.dataset.calAdd);
    };
  });

  // Dedicated corner "edit" / "+N mais" buttons edit existing items on that date
  root.querySelectorAll("[data-cal-edit-day]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const dt = btn.dataset.calEditDay;
      const dayEvs = evMap.get(dt) || [];
      if (!dayEvs.length) return;
      if (dayEvs.length === 1) {
        const only = dayEvs[0];
        if (only.kind === "task") {
          const task = (proj.tasks || []).find(x => x.id === only.id);
          if (task) openTaskModal(task, ui);
        } else {
          const ev = (proj.calendar || []).find(x => x.id === only.id);
          if (ev) openNewCalEventModal(ui, ev.date, ev);
        }
        return;
      }
      openDayItemsModal(dt, dayEvs, proj, ui);
    };
  });

  // Drag & Drop rescheduling exclusively on existing calendar items (month day-move + 24h day/hour move)
  let draggedPayload = null;
  let justDragged = false;
  let activeGhostEl = null;

  const clearDropGhost = () => {
    if (activeGhostEl) {
      activeGhostEl.remove();
      activeGhostEl = null;
    }
  };

  root.querySelectorAll("[draggable='true'][data-drag-id]").forEach(el => {
    el.addEventListener("dragstart", (e) => {
      if (e.target.closest(".cal-time-resize")) {
        e.preventDefault();
        return;
      }
      const rect = el.getBoundingClientRect();
      draggedPayload = {
        kind: el.dataset.dragKind,
        id: el.dataset.dragId,
        fromDate: el.dataset.dragDate,
        startTime: el.dataset.dragStart || "",
        endTime: el.dataset.dragEnd || "",
        durationMin: Number(el.dataset.dragDuration || 60),
        grabOffsetY: Math.max(0, Math.min(rect.height, e.clientY - rect.top))
      };
      justDragged = true;
      el.classList.add("cal-ev-dragging");
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", JSON.stringify(draggedPayload));
      }
    });

    el.addEventListener("dragend", () => {
      el.classList.remove("cal-ev-dragging");
      root.querySelectorAll(".cal-drop-over").forEach(c => c.classList.remove("cal-drop-over"));
      clearDropGhost();
      draggedPayload = null;
      setTimeout(() => { justDragged = false; }, 120);
    });
  });

  // 24h Timegrid Columns: drop changes BOTH date AND snapped HH:MM while preserving duration
  root.querySelectorAll("[data-cal-timegrid]").forEach(col => {
    const computeSnappedFromEvent = (e, payload) => {
      const rect = col.getBoundingClientRect();
      const rawY = (e.clientY - rect.top) - (payload?.grabOffsetY || 0);
      return computeDropMinutesFromY(rawY, HOUR_HEIGHT, 15);
    };

    col.addEventListener("dragover", (e) => {
      if (!draggedPayload && !e.dataTransfer?.types?.includes("text/plain")) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      col.classList.add("cal-drop-over");

      const snappedMin = computeSnappedFromEvent(e, draggedPayload);
      const durMin = Math.max(15, draggedPayload?.durationMin || 60);
      const endMin = Math.min(24 * 60 - 1, snappedMin + durMin);
      const topPx = (snappedMin / 60) * HOUR_HEIGHT;
      const heightPx = Math.max(24, (durMin / 60) * HOUR_HEIGHT);

      if (!activeGhostEl || activeGhostEl.parentElement !== col) {
        clearDropGhost();
        activeGhostEl = document.createElement("div");
        activeGhostEl.className = "cal-drop-ghost mono";
        col.appendChild(activeGhostEl);
      }
      activeGhostEl.style.top = `${topPx}px`;
      activeGhostEl.style.height = `${heightPx}px`;
      activeGhostEl.textContent = `${formatHHMM(snappedMin)} – ${formatHHMM(endMin)}`;
    });

    col.addEventListener("dragleave", (e) => {
      if (!col.contains(e.relatedTarget)) {
        col.classList.remove("cal-drop-over");
        if (activeGhostEl && activeGhostEl.parentElement === col) clearDropGhost();
      }
    });

    col.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      col.classList.remove("cal-drop-over");
      clearDropGhost();

      let payload = draggedPayload;
      if (!payload && e.dataTransfer) {
        try {
          const parsed = JSON.parse(e.dataTransfer.getData("text/plain") || "null");
          if (parsed && parsed.id && parsed.kind) payload = parsed;
        } catch (_) {}
      }
      if (!payload) return;

      const targetDate = col.dataset.calTimegrid;
      const snappedMin = computeSnappedFromEvent(e, payload);
      const shifted = shiftEventTimePreservingDuration(payload.startTime, payload.endTime, snappedMin, payload.durationMin || 60);

      if (payload.kind === "cal") {
        const ev = (proj.calendar || []).find(x => x.id === payload.id);
        if (!ev) return;
        ev.date = targetDate;
        ev.time = shifted.time;
        ev.endTime = shifted.endTime;
        store.save(true);
        ui?.toast?.(`Marco "${ev.title}" reagendado para ${formatShortBR(targetDate)} às ${shifted.time}–${shifted.endTime}.`);
      } else if (payload.kind === "task") {
        const task = (proj.tasks || []).find(x => x.id === payload.id);
        if (!task) return;
        task.startDate = targetDate;
        task.dueDate = targetDate;
        task.due = targetDate;
        task.startTime = shifted.time;
        task.endTime = shifted.endTime;
        store.save(true);
        ui?.toast?.(`Tarefa "${task.title}" reagendada para ${formatShortBR(targetDate)} às ${shifted.time}–${shifted.endTime}.`);
      }
    });
  });

  // Bottom resize handle on 24h timed blocks to stretch/shrink duration directly
  root.querySelectorAll(".cal-time-resize").forEach(handle => {
    handle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const block = handle.closest(".cal-time-block");
      if (!block) return;
      const startMin = Number(handle.dataset.resizeStart || 0);
      const startY = e.clientY;
      const startHeight = block.getBoundingClientRect().height;
      let latestEndMin = Math.min(24 * 60 - 1, startMin + Math.max(15, Math.round((startHeight / HOUR_HEIGHT) * 60)));

      const onMove = (ev) => {
        const dy = ev.clientY - startY;
        const newH = Math.max(24, startHeight + dy);
        const rawDur = Math.max(15, Math.round(((newH / HOUR_HEIGHT) * 60) / 15) * 15);
        latestEndMin = Math.min(24 * 60 - 1, startMin + rawDur);
        const snappedH = Math.max(24, ((latestEndMin - startMin) / 60) * HOUR_HEIGHT);
        block.style.height = `${snappedH}px`;
        const rangeEl = block.querySelector(".cal-time-block-range");
        if (rangeEl) rangeEl.textContent = `${formatHHMM(startMin)}–${formatHHMM(latestEndMin)}`;
      };

      const onUp = () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        const newEndStr = formatHHMM(latestEndMin);
        const kind = handle.dataset.resizeKind;
        const id = handle.dataset.resizeId;
        if (kind === "cal") {
          const ev = (proj.calendar || []).find(x => x.id === id);
          if (ev) {
            ev.endTime = newEndStr;
            store.save(true);
            ui?.toast?.(`Duração de "${ev.title}" ajustada até ${newEndStr}.`);
          }
        } else if (kind === "task") {
          const task = (proj.tasks || []).find(x => x.id === id);
          if (task) {
            task.endTime = newEndStr;
            store.save(true);
            ui?.toast?.(`Término de "${task.title}" ajustado para ${newEndStr}.`);
          }
        }
      };

      document.addEventListener("mousemove", onMove, { signal: moduleLifecycle.signal });
      document.addEventListener("mouseup", onUp, { signal: moduleLifecycle.signal });
    });
  });

  // Month cells & All-day trays act ONLY as drop targets for existing dragged items (NO click-to-create on empty cells!)
  root.querySelectorAll("[data-calday]:not([data-cal-timegrid])").forEach(cell => {
    cell.addEventListener("dragover", (e) => {
      if (!draggedPayload && !e.dataTransfer?.types?.includes("text/plain")) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      cell.classList.add("cal-drop-over");
    });

    cell.addEventListener("dragleave", (e) => {
      if (!cell.contains(e.relatedTarget)) {
        cell.classList.remove("cal-drop-over");
      }
    });

    cell.addEventListener("drop", (e) => {
      e.preventDefault();
      cell.classList.remove("cal-drop-over");
      let payload = draggedPayload;
      if (!payload && e.dataTransfer) {
        try {
          const parsed = JSON.parse(e.dataTransfer.getData("text/plain") || "null");
          if (parsed && parsed.id && parsed.kind) payload = parsed;
        } catch (_) {}
      }
      if (!payload) return;

      const targetDate = cell.dataset.calday;
      if (!targetDate || targetDate === payload.fromDate) return;

      if (payload.kind === "cal") {
        const ev = (proj.calendar || []).find(x => x.id === payload.id);
        if (!ev) return;
        ev.date = targetDate;
        store.save(true);
        ui?.toast?.(`Marco "${ev.title}" movido para ${formatShortBR(targetDate)}.`);
      } else if (payload.kind === "task") {
        const task = (proj.tasks || []).find(x => x.id === payload.id);
        if (!task) return;
        task.dueDate = targetDate;
        if (task.startDate) task.startDate = targetDate;
        store.save(true);
        ui?.toast?.(`Prazo de "${task.title}" movido para ${formatShortBR(targetDate)}.`);
      }
    });
  });

  // Existing item click / corner edit button opens edit window
  root.querySelectorAll("[data-caledit]").forEach(el => {
    el.onclick = (e) => {
      e.stopPropagation();
      if (justDragged || e.target.closest(".cal-time-resize")) return;
      const ev = (proj.calendar || []).find(x => x.id === el.dataset.caledit);
      if (ev) openNewCalEventModal(ui, ev.date, ev);
    };
  });
  root.querySelectorAll("[data-caltask]").forEach(el => {
    el.onclick = (e) => {
      e.stopPropagation();
      if (justDragged || e.target.closest(".cal-time-resize")) return;
      const task = (proj.tasks || []).find(x => x.id === el.dataset.caltask);
      if (task) openTaskModal(task, ui);
    };
  });

  root.querySelectorAll("[data-evdup]").forEach(b => {
    b.onclick = () => {
      const ev = proj.calendar.find(x => x.id === b.dataset.evdup);
      if (!ev) return;
      proj.calendar.push({ ...structuredClone(ev), id: "EV" + Date.now().toString(36), title: `${ev.title} (Cópia)` });
      store.save(true);
      ui.toast("Marco duplicado!");
    };
  });
  root.querySelectorAll("[data-evedit]").forEach(b => {
    b.onclick = () => { const ev = proj.calendar.find(x => x.id === b.dataset.evedit); if (ev) openNewCalEventModal(ui, ev.date, ev); };
  });
  root.querySelectorAll("[data-evdel]").forEach(b => {
    b.onclick = () => {
      const ev = proj.calendar.find(x => x.id === b.dataset.evdel);
      ui.confirmModal("Excluir Marco?", `Mover "${ev?.title || "marco"}" para a Lixeira (30 dias)?`, () => {
        store.pushUndoSnapshot?.(`Excluir marco ${ev?.title || ""}`);
        if (ev) store.moveToTrash?.("calendar", ev, ev.title);
        proj.calendar = proj.calendar.filter(x => x.id !== b.dataset.evdel);
        store.save(true);
        if (ui.toastUndo) ui.toastUndo("Marco movido para a lixeira.");
        else ui.toast("Marco removido.");
      });
    };
  });
}
