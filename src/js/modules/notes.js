import { store } from "../store.js";
import { esc, todayLocalYMD } from "../utils/helpers.js";
import { svgIcon } from "../utils/icons.js";
import { mountRichTextEditor } from "../utils/richtext.js";
import { openFloatingWindow, closeFloatingWindow } from "../utils/window-manager.js";

let activeNoteId = null;
let folderFilter = "Todas";
const selectedNoteIds = new Set();
let activeInlineRt = null;

async function exportSingleNoteMd(note, ui) {
  if (!note) return;
  const md = [
    `# ${note.title || "Anotação"}`,
    ``,
    `> Categoria: **${note.category || "Geral"}** | Atualizado em: **${note.updatedAt || todayLocalYMD()}**`,
    ``,
    stripHtmlForTxt(note.content || "")
  ].join("\n");
  const filename = `${(note.title || "nota").replace(/[^\w\d-]+/g, "_")}.md`;
  if (window.electronAPI?.saveTxt) {
    const res = await window.electronAPI.saveTxt({ filename, text: md });
    if (res?.ok) ui?.toast?.("Nota exportada em Markdown (.md)!");
  } else {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([md], { type: "text/markdown;charset=utf-8;" }));
    a.download = filename;
    a.click();
    ui?.toast?.("Nota exportada em Markdown (.md)!");
  }
}

export function setActiveNoteId(noteId) {
  if (noteId) activeNoteId = String(noteId);
}

function stripHtmlForTxt(raw) {
  const str = String(raw || "");
  if (!/<[a-z][\s\S]*>/i.test(str)) return str;
  const div = document.createElement("div");
  div.innerHTML = str.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h[1-6])>/gi, "\n");
  return (div.textContent || "").replace(/\n{3,}/g, "\n\n").trim();
}

function getNoteSnippet(raw) {
  const txt = stripHtmlForTxt(raw).replace(/\s+/g, " ").trim();
  return txt.length > 72 ? `${txt.slice(0, 72)}…` : txt;
}

export function createNewNote(ui) {
  const proj = store.getActiveProject();
  if (!proj) return;
  const n = {
    id: "N" + Date.now().toString(36),
    title: "Nova Ata / Anotação",
    category: "Ata",
    pinned: false,
    updatedAt: todayLocalYMD(),
    content: "<p><strong>Pauta da Reunião</strong></p><ul><li>Participantes:</li><li>Decisões:</li><li>Próximos passos:</li></ul>"
  };
  proj.notes = proj.notes || [];
  proj.notes.unshift(n);
  activeNoteId = n.id;
  store.save(true);
  ui?.toast?.("Nova nota criada!");
}

export function openNoteFloatingWindow(note, ui) {
  const proj = store.getActiveProject();
  if (!proj || !note) return;
  const uiCtx = ui || window.stageUi;
  const winId = `note-${note.id}`;
  let popRt = null;

  openFloatingWindow({
    id: winId,
    kind: "notes",
    title: note.title || "Anotação",
    subtitle: note.category || "Ata",
    icon: "notes",
    accent: "var(--neon-purple)",
    width: 640,
    height: 560,
    onClose: () => {
      try { popRt?.destroy?.(); } catch (_) {}
      popRt = null;
    },
    renderBody: (body, handle) => {
      body.innerHTML = `
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <input type="text" id="fwNoteTitle" value="${esc(note.title)}" style="flex:1;min-width:180px;font-weight:700;" placeholder="Título da nota...">
          <select id="fwNoteCat" style="width:135px;">
            ${["Ata", "Briefing", "Rider", "Ideia", "Checklist"].map(c => `<option ${note.category === c ? "selected" : ""}>${c}</option>`).join("")}
          </select>
        </div>
        <div id="fwNoteEditorMount" style="flex:1;display:flex;flex-direction:column;"></div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding-top:8px;border-top:1px solid var(--border);">
          <span style="font-size:11px;color:var(--muted);">Salvamento automático ativo</span>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-sm btn-danger" id="fwNoteDel">${svgIcon("trash", 13)} Excluir</button>
            <button type="button" class="btn btn-sm btn-neon" id="fwNoteClose">Concluir</button>
          </div>
        </div>
      `;

      body.querySelector("#fwNoteTitle").oninput = (e) => {
        note.title = e.target.value;
        note.updatedAt = todayLocalYMD();
        handle.setTitle(note.title || "Anotação", note.category);
        const listEl = document.getElementById(`nlist-title-${note.id}`);
        if (listEl) listEl.innerHTML = `${note.pinned ? `${svgIcon("pin", 12)} ` : ""}${esc(note.title)}`;
        const inlineInp = document.getElementById("noteTitleInp");
        if (inlineInp && activeNoteId === note.id) inlineInp.value = note.title;
        store.save(true, true);
      };

      body.querySelector("#fwNoteCat").onchange = (e) => {
        note.category = e.target.value;
        handle.setTitle(note.title || "Anotação", note.category);
        store.save(true);
      };

      popRt = mountRichTextEditor(body.querySelector("#fwNoteEditorMount"), {
        value: note.content || "",
        placeholder: "Escreva sua ata, checklist ou use @menções...",
        minHeight: 280,
        collabId: `note-float-${note.id}`,
        enableMentions: true,
        onChange: (html) => {
          note.content = html;
          note.updatedAt = todayLocalYMD();
          if (activeInlineRt && activeNoteId === note.id && document.activeElement !== activeInlineRt.surface) {
            activeInlineRt.setHtml(html);
          }
          store.save(true, true);
        }
      });

      body.querySelector("#fwNoteDel").onclick = () => {
        uiCtx?.confirmModal("Excluir Anotação?", `Mover "${note.title}" para a Lixeira (30 dias)?`, () => {
          store.pushUndoSnapshot?.(`Excluir nota ${note.title}`);
          store.moveToTrash?.("notes", note, note.title);
          proj.notes = (proj.notes || []).filter(x => x.id !== note.id);
          if (activeNoteId === note.id) activeNoteId = null;
          closeFloatingWindow(winId);
          store.save(true);
          if (uiCtx?.toastUndo) uiCtx.toastUndo("Anotação movida para a lixeira.");
          else uiCtx?.toast("Anotação excluída.");
        });
      };

      body.querySelector("#fwNoteClose").onclick = () => {
        closeFloatingWindow(winId);
        store.save(true, false);
      };
    }
  });
}

async function exportNotesTxt(proj, list, ui) {
  const sep = "=".repeat(64);
  const header = [
    `PROJETO / EVENTO: ${proj.name}`,
    `EXPORTADO EM: ${new Date().toLocaleString("pt-BR")}`,
    `TOTAL DE ANOTAÇÕES: ${list.length}`,
    sep,
    ""
  ].join("\n");

  const body = list.map((n, idx) => [
    `[${idx + 1}/${list.length}] ${n.title}`,
    `Categoria: ${n.category || "Geral"}  |  Atualizado em: ${n.updatedAt || "—"}`,
    "-".repeat(64),
    stripHtmlForTxt(n.content || ""),
    "",
    sep,
    ""
  ].join("\n")).join("\n");

  const fullText = header + "\n" + body;
  const filename = `${proj.name.replace(/[^\w\d-]+/g, "_")}_anotacoes_${todayLocalYMD()}.txt`;

  if (window.electronAPI?.saveTxt) {
    const res = await window.electronAPI.saveTxt({ filename, text: fullText });
    if (res?.ok) ui.toast(`${list.length} anotação(ões) exportada(s) em TXT!`);
  } else {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([fullText], { type: "text/plain;charset=utf-8;" }));
    a.download = filename;
    a.click();
    ui.toast(`${list.length} anotação(ões) exportada(s) em TXT!`);
  }
}

function collectNoteBacklinks(proj, note) {
  if (!proj || !note) return [];
  const titleLc = String(note.title || "").trim().toLowerCase();
  const idToken = String(note.id || "");
  const matches = (raw) => {
    const s = String(raw || "");
    if (!s) return false;
    if (idToken && s.includes(`data-mention-id="${idToken}"`)) return true;
    if (titleLc && titleLc.length >= 3 && s.toLowerCase().includes(titleLc)) return true;
    return false;
  };

  const out = [];
  (proj.tasks || []).forEach(t => {
    if (matches(t.title) || matches(t.notes)) {
      out.push({ kind: "Tarefa", icon: "tasks", label: `${t.id}: ${t.title}`, mod: "tasks", targetId: `task-${t.id}` });
    }
  });
  (proj.notes || []).forEach(n => {
    if (n.id === note.id) return;
    if (matches(n.title) || matches(n.content)) {
      out.push({ kind: "Nota", icon: "notes", label: n.title, mod: "notes", options: { noteId: n.id } });
    }
  });
  (proj.crm || []).forEach(c => {
    if (matches(c.notes)) {
      out.push({ kind: "CRM", icon: "crm", label: c.name, mod: "crm", options: { crmSearch: c.name } });
    }
  });
  (proj.aiChat?.general || []).forEach(m => {
    if (matches(m.content)) {
      out.push({ kind: "Mensagem", icon: "messages", label: `${m.authorName || "Chat"}: ${String(m.content || "").slice(0, 36)}`, mod: "ai" });
    }
  });
  (proj.aiChat?.groups || []).forEach(g => {
    (g.messages || []).forEach(m => {
      if (matches(m.content)) {
        out.push({ kind: g.name || "Grupo", icon: "messages", label: `${m.authorName || "Chat"}: ${String(m.content || "").slice(0, 36)}`, mod: "ai" });
      }
    });
  });
  return out.slice(0, 16);
}

function pushNoteRevision(note) {
  if (!note) return;
  note.history = Array.isArray(note.history) ? note.history : [];
  const last = note.history[0];
  if (last && last.content === note.content && Date.now() - Number(last.at || 0) < 20000) return;
  note.history.unshift({
    id: "rev-" + Date.now().toString(36),
    at: Date.now(),
    author: store.session?.name || "Produtor",
    title: note.title || "",
    content: note.content || ""
  });
  if (note.history.length > 15) note.history.length = 15;
}

function openNoteHistoryModal(note, ui, onRestored) {
  const hist = Array.isArray(note?.history) ? note.history : [];
  ui?.openModal(`Histórico de Versões — ${note?.title || "Nota"} (${hist.length})`, `
    <div class="trash-list">
      ${hist.length ? hist.map((rev, idx) => `
        <div class="trash-item" style="flex-direction:column;align-items:stretch;gap:6px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong style="font-size:12.5px;">v${hist.length - idx} • ${esc(new Date(rev.at).toLocaleString("pt-BR"))}</strong>
            <div style="display:flex;align-items:center;gap:6px;">
              <span class="chip">${esc(rev.author || "Produtor")}</span>
              <button type="button" class="btn btn-sm btn-neon" data-rev-restore="${idx}">${svgIcon("undo", 12)} Restaurar</button>
            </div>
          </div>
          <div style="font-size:11.5px;color:var(--muted);max-height:70px;overflow:hidden;">${esc(stripHtmlForTxt(rev.content).slice(0, 200) || "(vazio)")}</div>
        </div>
      `).join("") : `<div style="padding:24px;text-align:center;color:var(--muted);">Nenhuma versão anterior salva ainda. Edições geram revisões automaticamente.</div>`}
    </div>
  `, (body) => {
    body.querySelectorAll("[data-rev-restore]").forEach(btn => {
      btn.onclick = () => {
        const rev = hist[Number(btn.dataset.revRestore)];
        if (!rev) return;
        pushNoteRevision(note);
        note.content = rev.content;
        if (rev.title) note.title = rev.title;
        note.updatedAt = todayLocalYMD();
        store.save(true);
        ui.closeModal();
        ui.toast("Versão anterior restaurada!");
        if (typeof onRestored === "function") onRestored();
      };
    });
  });
}

export function renderNotes(root, ui) {
  const proj = store.getActiveProject();
  if (!proj) return;

  if (activeInlineRt) {
    try { activeInlineRt.destroy(); } catch (_) {}
    activeInlineRt = null;
  }

  const allNotes = [...(proj.notes || [])].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
  const folders = ["Todas", ...new Set(["Ata", "Briefing", "Rider", "Ideia", "Checklist", ...allNotes.map(n => n.category || "Geral")])];
  const notes = folderFilter === "Todas" ? allNotes : allNotes.filter(n => (n.category || "Geral") === folderFilter);

  const validIds = new Set(notes.map(n => n.id));
  for (const id of Array.from(selectedNoteIds)) {
    if (!validIds.has(id)) selectedNoteIds.delete(id);
  }

  const current = notes.find(n => n.id === activeNoteId) || allNotes.find(n => n.id === activeNoteId) || notes[0] || null;
  if (current) activeNoteId = current.id;
  const selCount = selectedNoteIds.size;

  root.innerHTML = `
    <div class="versions-split notes-workspace">
      <div class="card notes-list-pane">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:6px;">
          <h3 style="margin:0;">${svgIcon("notes", 15)} Atas & Notas (${notes.length})</h3>
          ${notes.length ? `<button type="button" class="micro-btn" id="btnToggleAllNotes">${selCount === notes.length ? "Limpar" : "Sel. Todas"}</button>` : ""}
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:10px;">
          ${folders.map(f => {
            const cnt = f === "Todas" ? allNotes.length : allNotes.filter(n => (n.category || "Geral") === f).length;
            if (f !== "Todas" && cnt === 0) return "";
            return `<button type="button" class="micro-btn ${folderFilter === f ? "btn-neon" : ""}" data-nfolder="${esc(f)}">${esc(f)} (${cnt})</button>`;
          }).join("")}
        </div>

        ${selCount > 0 ? `
          <div class="batch-bar">
            <strong>${selCount} selecionada(s)</strong>
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm" id="btnBatchDup" title="Duplicar selecionadas">${svgIcon("duplicate", 13)} Duplicar</button>
              <button type="button" class="btn btn-sm btn-neon" id="btnBatchExport" title="Exportar selecionadas em TXT">${svgIcon("download", 13)} TXT</button>
              <button type="button" class="btn btn-sm btn-danger" id="btnBatchDel" title="Excluir selecionadas">${svgIcon("trash", 13)}</button>
            </div>
          </div>
        ` : ""}

        <div class="notes-list-scroll">
          ${notes.map(n => {
            const isSel = selectedNoteIds.has(n.id);
            const snippet = getNoteSnippet(n.content);
            return `
              <div data-nid="${esc(n.id)}" data-collab-id="note-item-${esc(n.id)}" style="display:flex;align-items:flex-start;gap:8px;padding:9px 10px;border-radius:8px;cursor:pointer;margin-bottom:6px;border:1px solid ${current?.id === n.id ? "var(--neon-cyan)" : (isSel ? "var(--neon-purple)" : "var(--border)")};background:${current?.id === n.id ? "rgba(0,240,181,0.1)" : (isSel ? "rgba(168,85,247,0.1)" : "transparent")};">
                <input type="checkbox" data-nchk="${esc(n.id)}" ${isSel ? "checked" : ""} style="margin-top:3px;">
                <div style="flex:1;min-width:0;">
                  <div style="font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:5px;" id="nlist-title-${esc(n.id)}">${n.pinned ? `<span class="note-pin-badge">${svgIcon("pin", 10)} Fixada</span>` : ""}<span style="overflow:hidden;text-overflow:ellipsis;">${esc(n.title)}</span></div>
                  ${snippet ? `<div style="font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px;">${esc(snippet)}</div>` : ""}
                  <div style="font-size:10.5px;color:var(--muted);display:flex;justify-content:space-between;margin-top:3px;">
                    <span>${esc(n.category)}</span><span class="mono">${esc(n.updatedAt)}</span>
                  </div>
                </div>
              </div>
            `;
          }).join("") || `<div style="color:var(--muted);font-size:12.5px;padding:12px 4px;">Nenhuma nota ainda.</div>`}
        </div>
      </div>

      <div class="card notes-editor-pane">
        ${current ? `
          <div class="notes-editor-header">
            <div class="notes-title-row">
              <input type="text" id="noteTitleInp" data-mentions="1" value="${esc(current.title)}" style="flex:1;min-width:180px;font-weight:700;font-size:15px;" data-collab-id="note-title-${esc(current.id)}">
              <select id="noteCatInp" style="width:125px;">
                ${["Ata", "Briefing", "Rider", "Ideia", "Checklist"].map(c => `<option ${current.category === c ? "selected" : ""}>${c}</option>`).join("")}
              </select>
              <select id="notePhaseInp" style="width:140px;" title="Fase do Projeto">
                <option value="">Sem fase</option>
                ${(typeof store.getProjectPhases === "function" ? store.getProjectPhases(proj) : (proj.phases || [])).map(ph => `<option value="${esc(ph.name)}" ${(current.phase || "") === ph.name ? "selected" : ""}>${esc(ph.name)}</option>`).join("")}
              </select>
            </div>
            <div class="notes-actions-row">
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn btn-sm btn-ghost" id="btnNoteHistory" title="Histórico de versões (${(current.history || []).length})">${svgIcon("clock", 13)} Histórico</button>
                <button type="button" class="btn btn-sm btn-ghost" id="btnPopoutNote" title="Abrir em janela flutuante">${svgIcon("window", 13)} Destacar</button>
                <button type="button" class="btn btn-sm btn-ghost" id="btnPinNote">${svgIcon("pin", 13)} ${current.pinned ? "Desafixar" : "Fixar"}</button>
              </div>
              <div style="display:flex;gap:5px;flex-wrap:wrap;">
                <button type="button" class="btn btn-sm btn-ghost" id="btnDupSingle" title="Duplicar nota">${svgIcon("duplicate", 13)}</button>
                <button type="button" class="btn btn-sm btn-ghost" id="btnExpNoteMd" title="Exportar nota em Markdown (.md)">${svgIcon("download", 13)} .md</button>
                <button type="button" class="btn btn-sm btn-ghost" id="btnExpNotePdf" title="Exportar nota em PDF">${svgIcon("printer", 13)} PDF</button>
                <button type="button" class="btn btn-sm btn-danger" id="btnDelNote" title="Excluir nota">${svgIcon("trash", 13)}</button>
              </div>
            </div>
          </div>
          <div id="noteContentMount" style="flex:1;display:flex;flex-direction:column;"></div>
          ${(() => {
            const bl = collectNoteBacklinks(proj, current);
            return `
              <div class="note-backlinks">
                <div class="section-micro" style="margin:0;"><span>${svgIcon("link", 11)} Citado em (${bl.length})</span></div>
                ${bl.length ? `
                  <div class="note-backlinks-list">
                    ${bl.map((b, idx) => `
                      <button type="button" class="note-backlink-chip" data-bl-idx="${idx}" title="Abrir ${esc(b.kind)}">
                        ${svgIcon(b.icon, 12)}
                        <span style="color:var(--muted);font-size:10px;">${esc(b.kind)}</span>
                        <span>${esc(b.label)}</span>
                      </button>
                    `).join("")}
                  </div>
                ` : `<span style="font-size:11.5px;color:var(--muted);">Nenhuma referência encontrada ainda. Cite esta nota com @ em tarefas, contatos ou mensagens.</span>`}
              </div>
            `;
          })()}
        ` : `<div style="color:var(--muted);padding:40px;text-align:center;">Clique em "+ Nova Nota" no topo para começar uma ata.</div>`}
      </div>
    </div>
  `;

  root.querySelectorAll("[data-nfolder]").forEach(btn => {
    btn.onclick = () => { folderFilter = btn.dataset.nfolder; renderNotes(root, ui); };
  });

  const btnAll = root.querySelector("#btnToggleAllNotes");
  if (btnAll) {
    btnAll.onclick = () => {
      if (selectedNoteIds.size === notes.length) selectedNoteIds.clear();
      else notes.forEach(n => selectedNoteIds.add(n.id));
      renderNotes(root, ui);
    };
  }
  root.querySelectorAll("[data-nchk]").forEach(chk => {
    chk.onclick = (e) => {
      e.stopPropagation();
      const id = chk.dataset.nchk;
      if (chk.checked) selectedNoteIds.add(id);
      else selectedNoteIds.delete(id);
      renderNotes(root, ui);
    };
  });

  const btnBatchDup = root.querySelector("#btnBatchDup");
  if (btnBatchDup) {
    btnBatchDup.onclick = () => {
      const toDup = notes.filter(n => selectedNoteIds.has(n.id));
      toDup.forEach((n, i) => {
        proj.notes.unshift({
          ...n,
          id: "N" + Date.now().toString(36) + i,
          title: `${n.title} (Cópia)`,
          pinned: false,
          updatedAt: todayLocalYMD()
        });
      });
      selectedNoteIds.clear();
      store.save(true);
      ui.toast(`${toDup.length} anotação(ões) duplicada(s)!`);
    };
  }

  const btnBatchExp = root.querySelector("#btnBatchExport");
  if (btnBatchExp) {
    btnBatchExp.onclick = () => {
      const toExp = notes.filter(n => selectedNoteIds.has(n.id));
      if (toExp.length) exportNotesTxt(proj, toExp, ui);
    };
  }

  const btnBatchDel = root.querySelector("#btnBatchDel");
  if (btnBatchDel) {
    btnBatchDel.onclick = () => {
      const cnt = selectedNoteIds.size;
      ui.confirmModal("Excluir anotações selecionadas?", `Mover ${cnt} anotação(ões) para a Lixeira (30 dias)?`, () => {
        store.pushUndoSnapshot?.(`Excluir ${cnt} anotações`);
        notes.filter(n => selectedNoteIds.has(n.id)).forEach(n => store.moveToTrash?.("notes", n, n.title));
        proj.notes = proj.notes.filter(n => !selectedNoteIds.has(n.id));
        selectedNoteIds.clear();
        activeNoteId = null;
        store.save(true);
        if (ui.toastUndo) ui.toastUndo(`${cnt} anotação(ões) movida(s) para a lixeira.`);
        else ui.toast(`${cnt} anotação(ões) excluída(s).`);
      });
    };
  }

  root.querySelectorAll("[data-nid]").forEach(el => {
    el.onclick = () => { activeNoteId = el.dataset.nid; renderNotes(root, ui); };
  });

  if (current) {
    root.querySelector("#noteTitleInp").oninput = (e) => {
      current.title = e.target.value;
      current.updatedAt = todayLocalYMD();
      const listEl = root.querySelector(`#nlist-title-${CSS.escape(current.id)}`);
      if (listEl) listEl.innerHTML = `${current.pinned ? `${svgIcon("pin", 12)} ` : ""}${esc(current.title)}`;
      store.save(true, true);
    };
    root.querySelector("#noteCatInp").onchange = (e) => { current.category = e.target.value; store.save(true); };
    const phaseInp = root.querySelector("#notePhaseInp");
    if (phaseInp) phaseInp.onchange = (e) => { current.phase = e.target.value; store.save(true); };
    const histBtn = root.querySelector("#btnNoteHistory");
    if (histBtn) histBtn.onclick = () => openNoteHistoryModal(current, ui, () => renderNotes(root, ui));
    root.querySelector("#btnPopoutNote").onclick = () => openNoteFloatingWindow(current, ui);
    root.querySelector("#btnPinNote").onclick = () => { current.pinned = !current.pinned; store.save(true); };
    root.querySelector("#btnDupSingle").onclick = () => {
      const copy = { ...current, id: "N" + Date.now().toString(36), title: `${current.title} (Cópia)`, pinned: false };
      proj.notes.unshift(copy);
      activeNoteId = copy.id;
      store.save(true);
      ui.toast("Anotação duplicada!");
    };
    root.querySelector("#btnExpNoteMd").onclick = () => exportSingleNoteMd(current, ui);
    root.querySelector("#btnExpNotePdf").onclick = () => {
      const html = `
        <h1>${esc(current.title || "Anotação")}</h1>
        <p class="meta">Projeto: ${esc(proj.name)} • Pasta: ${esc(current.category || "Geral")} • Atualizado em ${esc(current.updatedAt || todayLocalYMD())}</p>
        <div>${current.content || ""}</div>
      `;
      ui?.exportReportPdf?.(`Nota_${current.title || current.id}`, html);
    };
    root.querySelector("#btnDelNote").onclick = () => {
      ui.confirmModal("Excluir Anotação?", `Mover "${current.title}" para a Lixeira (30 dias)?`, () => {
        store.pushUndoSnapshot?.(`Excluir nota ${current.title}`);
        store.moveToTrash?.("notes", current, current.title);
        proj.notes = proj.notes.filter(x => x.id !== current.id);
        activeNoteId = null;
        store.save(true);
        if (ui.toastUndo) ui.toastUndo("Anotação movida para a lixeira.");
        else ui.toast("Anotação excluída.");
      });
    };

    const blList = collectNoteBacklinks(proj, current);
    root.querySelectorAll("[data-bl-idx]").forEach(btn => {
      btn.onclick = () => {
        const b = blList[Number(btn.dataset.blIdx)];
        if (b) window.navigateTo?.(b.mod, b.targetId || null, b.options || {});
      };
    });

    const mount = root.querySelector("#noteContentMount");
    activeInlineRt = mountRichTextEditor(mount, {
      value: current.content || "",
      placeholder: "Escreva sua ata, briefing, checklist interativo ou use @menções...",
      minHeight: 340,
      collabId: `note-body-${current.id}`,
      enableMentions: true,
      onChange: (html) => {
        pushNoteRevision(current);
        current.content = html;
        current.updatedAt = todayLocalYMD();
        store.save(true, true);
      }
    });
  }
}
