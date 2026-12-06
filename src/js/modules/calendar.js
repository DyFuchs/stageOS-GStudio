import { store } from "../store.js";
import { esc, todayLocalYMD } from "../utils/helpers.js";
import { svgIcon } from "../utils/icons.js";
import { mountRichTextEditor, renderRichHtml } from "../utils/richtext.js";
import { openFloatingWindow, closeFloatingWindow } from "../utils/window-manager.js";
import { openTaskModal } from "./tasks.js";

let calYear = new Date().getFullYear();
let calMonth = new Date().getMonth();
let calViewMode = "month"; // "month" | "week" | "ros"
let calWeekAnchor = new Date();
let rosDateFilter = "";

function parseHHMM(str) {
  const m = String(str || "").match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function fmtDuration(startStr, endStr) {
  const s = parseHHMM(startStr);
  const e = parseHHMM(endStr);
  if (s === null || e === null || e <= s) return "";
  const diff = e - s;
  const h = Math.floor(diff / 60);
  const m = diff % 60;
  return h > 0 ? `${h}h${m ? String(m).padStart(2, "0") + "m" : ""}` : `${m}min`;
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
    const tMatch = String(ev.time || "").match(/^(\d{1,2}):(\d{2})/);
    let dtStart = `DTSTART;VALUE=DATE:${ymd}`;
    let dtEnd = `DTEND;VALUE=DATE:${ymd}`;
    if (tMatch) {
      const hh = String(Math.min(23, Number(tMatch[1]))).padStart(2, "0");
      const mm = tMatch[2];
      const hhEnd = String(Math.min(23, Number(tMatch[1]) + 1)).padStart(2, "0");
      dtStart = `DTSTART:${ymd}T${hh}${mm}00`;
      dtEnd = `DTEND:${ymd}T${hhEnd}${mm}00`;
    }
    lines.push(
      "BEGIN:VEVENT",
      `UID:stageos-cal-${ev.id}@stageos.local`,
      `DTSTAMP:${stamp}`,
      dtStart,
      dtEnd,
      `SUMMARY:${escIcsText(ev.title)}`,
      `CATEGORIES:${escIcsText(ev.category || "Evento")}`,
      `DESCRIPTION:${escIcsText(ev.notes || "")}`,
      "END:VEVENT"
    );
  });

  (proj.tasks || []).forEach(t => {
    if (!t?.dueDate || !/^\d{4}-\d{2}-\d{2}/.test(t.dueDate)) return;
    const ymd = t.dueDate.slice(0, 10).replace(/-/g, "");
    lines.push(
      "BEGIN:VEVENT",
      `UID:stageos-task-${t.id}@stageos.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${ymd}`,
      `DTEND;VALUE=DATE:${ymd}`,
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

export function openNewCalEventModal(ui, presetDate = "", existing = null) {
  const proj = store.getActiveProject();
  if (!proj) return;
  const uiCtx = ui || window.stageUi;
  const isEdit = Boolean(existing);
  const winId = isEdit ? `cal-${existing.id}` : `cal-new-${Date.now().toString(36)}`;

  let notesHtml = existing?.notes || "";
  let rtEditor = null;

  openFloatingWindow({
    id: winId,
    kind: "calendar",
    title: isEdit ? `Marco: ${existing.title}` : "Novo Marco no Calendário",
    subtitle: existing?.date || presetDate || proj.date || "",
    icon: "calendar",
    accent: "var(--neon-cyan)",
    width: 560,
    height: 575,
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
        <div class="grid-3">
          <div class="field"><label>Data</label><input type="date" id="mCalDate" value="${esc(existing?.date || presetDate || proj.date)}"></div>
          <div class="field"><label>Início</label><input type="text" id="mCalTime" value="${esc(existing?.time || "18:00")}" placeholder="18:00"></div>
          <div class="field"><label>Término (opcional)</label><input type="text" id="mCalEndTime" value="${esc(existing?.endTime || "")}" placeholder="19:30"></div>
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
        <div class="field"><label>Lembrete</label>
          <select id="mCalRem">
            <option value="0" ${remMin === 0 ? "selected" : ""}>Sem lembrete</option>
            <option value="15" ${remMin === 15 ? "selected" : ""}>15 min antes</option>
            <option value="30" ${remMin === 30 ? "selected" : ""}>30 min antes</option>
            <option value="60" ${remMin === 60 ? "selected" : ""}>1 hora antes</option>
            <option value="1440" ${remMin === 1440 ? "selected" : ""}>1 dia antes</option>
          </select>
        </div>
        <div class="field">
          <label>Observações / Detalhes</label>
          <div id="mCalNotesMount"></div>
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
      titleInp.oninput = (e) => {
        const val = e.target.value.trim();
        handle.setTitle(val ? `Marco: ${val}` : (isEdit ? "Editar Marco" : "Novo Marco no Calendário"));
      };

      const notesMount = body.querySelector("#mCalNotesMount");
      rtEditor = mountRichTextEditor(notesMount, {
        value: notesHtml,
        placeholder: "Local, responsáveis, pauta, links, checklist ou @menções...",
        minHeight: 150,
        collabId: `cal-notes-${existing?.id || "new"}`,
        enableMentions: true,
        onChange: (html) => { notesHtml = html; }
      });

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
        const title = titleInp.value.trim();
        const date = body.querySelector("#mCalDate").value;
        if (!title || !date) return uiCtx?.toast("Informe título e data.");
        const finalNotes = rtEditor ? rtEditor.getHtml() : notesHtml;
        const data = {
          date,
          time: body.querySelector("#mCalTime").value.trim() || "00:00",
          endTime: body.querySelector("#mCalEndTime")?.value.trim() || "",
          title,
          category: body.querySelector("#mCalCat").value,
          phase: body.querySelector("#mCalPhase")?.value || "",
          color: body.querySelector("#mCalColor")?.value || "#00f0b5",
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

export function renderCalendar(root, ui) {
  const proj = store.getActiveProject();
  if (!proj) return;
  const firstDay = new Date(calYear, calMonth, 1);
  const startDow = firstDay.getDay();
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
  const monthLabel = firstDay.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  const todayStr = todayLocalYMD();

  const evMap = new Map();
  const pushEv = (dt, ev) => { if (!evMap.has(dt)) evMap.set(dt, []); evMap.get(dt).push(ev); };
  (proj.calendar || []).forEach(e => pushEv(e.date, { ...e, kind: "cal" }));
  (proj.tasks || []).forEach(t => { if (t.dueDate) pushEv(t.dueDate, { id: t.id, title: t.title, time: t.due || "", kind: "task" }); });

  const cells = [];
  for (let i = 0; i < startDow; i++) cells.push(`<div></div>`);
  for (let d = 1; d <= daysInMonth; d++) {
    const dt = `${calYear}-${String(calMonth + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const dayEvs = evMap.get(dt) || [];
    cells.push(`
      <div class="cal-cell ${dt === todayStr ? "today" : ""}" data-calday="${dt}" data-collab-id="cal-${dt}">
        <div class="cal-num">${d}</div>
        ${dayEvs.slice(0, 3).map(ev => `<div class="cal-ev ${ev.kind === "task" ? "task" : ""}" ${ev.color ? `style="border-left-color:${esc(ev.color)};background:${esc(ev.color)}24;"` : ""} ${ev.kind === "cal" ? `data-caledit="${esc(ev.id)}"` : `data-caltask="${esc(ev.id)}"`} title="${esc(ev.title)}">${ev.time ? esc(ev.time) + " " : ""}${esc(ev.title)}</div>`).join("")}
        ${dayEvs.length > 3 ? `<div style="font-size:10px;color:var(--muted);">+${dayEvs.length - 3} mais</div>` : ""}
      </div>
    `);
  }

  const weekStart = getSundayOfWeek(calWeekAnchor);
  const weekDays = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(weekStart);
    d.setDate(weekStart.getDate() + i);
    return d;
  });
  const weekLabel = `${weekDays[0].toLocaleDateString("pt-BR", { day: "2-digit", month: "short" })} – ${weekDays[6].toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" })}`;
  const dowNames = ["DOM", "SEG", "TER", "QUA", "QUI", "SEX", "SÁB"];

  const rosDates = [...new Set((proj.calendar || []).map(e => e.date).filter(Boolean))].sort();
  if (!rosDateFilter || (rosDates.length && !rosDates.includes(rosDateFilter))) {
    rosDateFilter = rosDates.includes(proj.date) ? proj.date : (rosDates[0] || proj.date || todayStr);
  }
  const rosEvents = (proj.calendar || [])
    .filter(e => !rosDateFilter || e.date === rosDateFilter)
    .sort((a, b) => String(a.time || "00:00").localeCompare(String(b.time || "00:00")));

  root.innerHTML = `
    <div class="card">
      <div class="toolbar" style="margin-bottom:12px;">
        <div class="toolbar-group">
          <div class="seg-control">
            <button type="button" class="seg-btn ${calViewMode === "month" ? "active" : ""}" id="calModeMonth">${svgIcon("calendar", 13)} Mensal</button>
            <button type="button" class="seg-btn ${calViewMode === "week" ? "active" : ""}" id="calModeWeek">${svgIcon("list", 13)} Semanal (7d)</button>
            <button type="button" class="seg-btn ${calViewMode === "ros" ? "active" : ""}" id="calModeRos">${svgIcon("clock", 13)} Run-of-Show</button>
          </div>
          ${calViewMode !== "ros" ? `
            <button type="button" class="btn btn-sm" id="calPrev" aria-label="Anterior">${svgIcon("chevron-left", 14)}</button>
            <strong style="font-family:var(--font-display);text-transform:uppercase;font-size:15px;">${esc(calViewMode === "week" ? weekLabel : monthLabel)}</strong>
            <button type="button" class="btn btn-sm" id="calNext" aria-label="Próximo">${svgIcon("chevron-right", 14)}</button>
            <button type="button" class="btn btn-sm btn-ghost" id="calToday">Hoje</button>
          ` : `
            <select id="rosDateSel" style="width:165px;">
              ${rosDates.length ? rosDates.map(dt => `<option value="${esc(dt)}" ${dt === rosDateFilter ? "selected" : ""}>${esc(dt)}</option>`).join("") : `<option value="${esc(rosDateFilter)}">${esc(rosDateFilter)}</option>`}
              <option value="__ALL__" ${rosDateFilter === "__ALL__" ? "selected" : ""}>Todas as Datas</option>
            </select>
            <button type="button" class="btn btn-sm btn-neon" id="rosExportPdf">${svgIcon("printer", 13)} Roteiro PDF</button>
          `}
        </div>
        <div class="toolbar-group">
          <button type="button" class="btn btn-sm" id="calExportIcs" title="Exportar eventos e prazos em formato iCalendar (.ics)">${svgIcon("download", 13)} Exportar .ics</button>
          <span class="chip chip-cyan">Data do Evento: ${esc(proj.date)}</span>
        </div>
      </div>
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
            }).join("") || `<div style="color:var(--muted);padding:18px;text-align:center;">Nenhum item no Run-of-Show para esta data. Clique em "+ Novo Marco" para montar o lineup/roteiro!</div>`}
          </div>
        ` : calViewMode === "week" ? `
          <div class="cal-week-grid">
            ${weekDays.map((d, idx) => {
              const dt = toYMD(d);
              const dayEvs = evMap.get(dt) || [];
              return `
                <div class="cal-week-col ${dt === todayStr ? "today" : ""}" data-calday="${dt}" data-collab-id="cal-${dt}">
                  <div class="cal-week-head">
                    <span>${dowNames[idx]}</span>
                    <strong style="color:${dt === todayStr ? "var(--neon-cyan)" : "var(--text)"};">${d.getDate()}/${String(d.getMonth() + 1).padStart(2, "0")}</strong>
                  </div>
                  ${dayEvs.length ? dayEvs.map(ev => `
                    <div class="cal-ev ${ev.kind === "task" ? "task" : ""}" style="white-space:normal;padding:4px 6px;" ${ev.kind === "cal" ? `data-caledit="${esc(ev.id)}"` : `data-caltask="${esc(ev.id)}"`} title="${esc(ev.title)}">
                      ${ev.time ? `<span class="mono" style="font-size:9.5px;opacity:0.8;">${esc(ev.time)}</span> ` : ""}${esc(ev.title)}
                    </div>
                  `).join("") : `<div style="font-size:11px;color:var(--muted);opacity:0.6;margin-top:8px;text-align:center;">Livre</div>`}
                </div>
              `;
            }).join("")}
          </div>
        ` : `
          <div class="cal-grid" style="min-width:520px;">
            ${dowNames.map(d => `<div class="cal-dow">${d}</div>`).join("")}
            ${cells.join("")}
          </div>
        `}
      </div>
    </div>
    <div class="card">
      <h3>${svgIcon("pin", 15)} Marcos Cadastrados (${(proj.calendar || []).length})</h3>
      ${(proj.calendar || []).map(e => `
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;padding:9px 11px;border:1px solid var(--border);border-radius:8px;margin-bottom:6px;flex-wrap:wrap;" data-collab-id="calev-${esc(e.id)}">
          <div style="flex:1;min-width:200px;">
            <span class="chip chip-cyan">${esc(e.date)} ${esc(e.time)}</span>
            <span class="chip" style="margin-left:4px;">${esc(e.category || "Evento")}</span>
            ${Number(e.reminderMinutes) > 0 ? `<span class="chip chip-warn" style="margin-left:4px;" title="Lembrete ativo">${svgIcon("bell", 11)} ${e.reminderMinutes >= 60 ? `${Math.round(e.reminderMinutes / 60)}h` : `${e.reminderMinutes}m`}</span>` : ""}
            <strong style="margin-left:8px;">${esc(e.title)}</strong>
            ${e.notes ? `<div style="font-size:12px;color:var(--muted);margin-top:5px;">${renderRichHtml(e.notes)}</div>` : ""}
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0;">
            <button type="button" class="icon-btn" style="width:26px;height:26px;" data-evdup="${esc(e.id)}" title="Duplicar">${svgIcon("duplicate", 13)}</button>
            <button type="button" class="icon-btn" style="width:26px;height:26px;" data-evedit="${esc(e.id)}" title="Editar">${svgIcon("edit", 13)}</button>
            <button type="button" class="icon-btn" style="width:26px;height:26px;" data-evdel="${esc(e.id)}" title="Excluir">${svgIcon("trash", 13)}</button>
          </div>
        </div>
      `).join("") || `<div style="color:var(--muted);">Clique em qualquer dia do calendário para adicionar um marco.</div>`}
    </div>
  `;

  root.querySelector("#calModeMonth").onclick = () => { calViewMode = "month"; renderCalendar(root, ui); };
  root.querySelector("#calModeWeek").onclick = () => { calViewMode = "week"; renderCalendar(root, ui); };
  root.querySelector("#calModeRos").onclick = () => { calViewMode = "ros"; renderCalendar(root, ui); };
  root.querySelector("#calExportIcs").onclick = () => exportCalendarIcs(proj, ui);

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
    } else {
      calMonth--; if (calMonth < 0) { calMonth = 11; calYear--; }
    }
    renderCalendar(root, ui);
  };
  const nextBtn = root.querySelector("#calNext");
  if (nextBtn) nextBtn.onclick = () => {
    if (calViewMode === "week") {
      calWeekAnchor = new Date(calWeekAnchor.getTime() + 7 * 86400000);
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
    calWeekAnchor = n;
    renderCalendar(root, ui);
  };
  root.querySelectorAll("[data-caledit]").forEach(el => {
    el.onclick = (e) => {
      e.stopPropagation();
      const ev = proj.calendar.find(x => x.id === el.dataset.caledit);
      if (ev) openNewCalEventModal(ui, ev.date, ev);
    };
  });
  root.querySelectorAll("[data-caltask]").forEach(el => {
    el.onclick = (e) => {
      e.stopPropagation();
      const task = proj.tasks.find(x => x.id === el.dataset.caltask);
      if (task) openTaskModal(task, ui);
    };
  });
  root.querySelectorAll("[data-calday]").forEach(c => {
    c.onclick = () => openNewCalEventModal(ui, c.dataset.calday);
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
