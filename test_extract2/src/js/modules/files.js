import { store } from "../store.js";
import { esc } from "../utils/helpers.js";
import { svgIcon } from "../utils/icons.js";
import { mountRichTextEditor, renderRichHtml } from "../utils/richtext.js";
import { openFloatingWindow, closeFloatingWindow } from "../utils/window-manager.js";

export function openNewFileModal(ui, existing = null) {
  const proj = store.getActiveProject();
  if (!proj) return;
  const uiCtx = ui || window.stageUi;
  const isEdit = Boolean(existing);
  const winId = isEdit ? `file-${existing.id}` : `file-new-${Date.now().toString(36)}`;

  let notesHtml = existing?.notes || "";
  let rtEditor = null;

  openFloatingWindow({
    id: winId,
    kind: "files",
    title: isEdit ? `Arquivo: ${existing.name}` : "Novo Arquivo / Link",
    subtitle: existing?.category || "Drive / Nuvem",
    icon: "files",
    accent: "var(--neon-blue)",
    width: 580,
    height: 550,
    onClose: () => {
      try { rtEditor?.destroy?.(); } catch (_) {}
      rtEditor = null;
    },
    renderBody: (body, handle) => {
      body.innerHTML = `
        <div class="field">
          <label>Nome do Recurso</label>
          <input type="text" id="mFileName" value="${esc(existing?.name || "")}" placeholder="Ex: Rider Técnico PDF / Pasta Fotos">
        </div>
        <div class="grid-2">
          <div class="field"><label>Categoria</label>
            <select id="mFileCat">
              ${["Drive / Nuvem", "Contrato / Jurídico", "Rider / Planta", "Bilheteria", "Mídia / Design", "Planilha"].map(c => `<option ${(existing?.category || "Drive / Nuvem") === c ? "selected" : ""}>${c}</option>`).join("")}
            </select>
          </div>
          <div class="field"><label>URL</label><input type="url" id="mFileUrl" value="${esc(existing?.url || "")}" placeholder="https://..."></div>
        </div>
        <div class="field" style="flex:1;display:flex;flex-direction:column;">
          <label>Descrição & Detalhes</label>
          <div id="mFileNotesMount"></div>
        </div>
        <div style="display:flex;justify-content:space-between;gap:8px;margin-top:auto;padding-top:8px;border-top:1px solid var(--border);">
          ${isEdit ? `<button type="button" class="btn btn-danger btn-sm" id="mDelFile">${svgIcon("trash", 13)} Excluir</button>` : `<span></span>`}
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn btn-ghost btn-sm" id="mCancel">Cancelar</button>
            <button type="button" class="btn btn-neon btn-sm" id="mSaveFile">${isEdit ? "Salvar Alterações" : "Salvar Link"}</button>
          </div>
        </div>
      `;

      const nameInp = body.querySelector("#mFileName");
      nameInp.oninput = (e) => {
        const val = e.target.value.trim();
        handle.setTitle(val ? `Arquivo: ${val}` : (isEdit ? "Editar Arquivo / Link" : "Novo Arquivo / Link"));
      };

      rtEditor = mountRichTextEditor(body.querySelector("#mFileNotesMount"), {
        value: notesHtml,
        placeholder: "Observações detalhadas, instruções de uso, checklist ou @menções...",
        minHeight: 170,
        collabId: `file-notes-${existing?.id || "new"}`,
        enableMentions: true,
        onChange: (html) => { notesHtml = html; }
      });

      body.querySelector("#mCancel").onclick = () => closeFloatingWindow(winId);
      const delBtn = body.querySelector("#mDelFile");
      if (delBtn) {
        delBtn.onclick = () => {
          uiCtx?.confirmModal("Excluir Recurso?", `Mover "${existing.name}" para a Lixeira (30 dias)?`, () => {
            store.pushUndoSnapshot?.(`Excluir recurso ${existing.name}`);
            store.moveToTrash?.("files", existing, existing.name);
            proj.files = (proj.files || []).filter(x => x.id !== existing.id);
            closeFloatingWindow(winId);
            store.save(true);
            if (uiCtx?.toastUndo) uiCtx.toastUndo("Recurso movido para a lixeira.");
            else uiCtx?.toast("Recurso removido.");
          });
        };
      }
      body.querySelector("#mSaveFile").onclick = () => {
        const name = nameInp.value.trim();
        if (!name) return uiCtx?.toast("Informe o nome do recurso.");
        const finalNotes = rtEditor ? rtEditor.getHtml() : notesHtml;
        const data = {
          name,
          category: body.querySelector("#mFileCat").value,
          url: body.querySelector("#mFileUrl").value.trim(),
          notes: finalNotes
        };
        if (isEdit) Object.assign(existing, data);
        else {
          proj.files = proj.files || [];
          proj.files.unshift({ id: "FL" + Date.now().toString(36), ...data });
        }
        closeFloatingWindow(winId);
        store.save(true);
        uiCtx?.toast(isEdit ? "Arquivo/Link atualizado!" : "Arquivo/Link adicionado!");
      };
    }
  });
}

async function openFileLightbox(file, ui) {
  if (!file) return;
  document.getElementById("fileLightboxOverlay")?.remove();

  let imgSrc = file.dataUrl && /^data:image\//i.test(file.dataUrl) ? file.dataUrl : "";
  let textBody = file.textContent || file.textPreview || "";

  if (!imgSrc && !textBody && file.localPath && window.electronAPI?.readLocalFile) {
    try {
      const res = await window.electronAPI.readLocalFile(file.localPath);
      if (res?.ok) {
        if (res.dataUrl && /^data:image\//i.test(res.dataUrl)) imgSrc = res.dataUrl;
        else if (res.textContent || res.textPreview) textBody = res.textContent || res.textPreview;
      }
    } catch (_) {}
  }

  const ov = document.createElement("div");
  ov.id = "fileLightboxOverlay";
  ov.className = "file-lightbox";
  ov.setAttribute("role", "dialog");
  ov.setAttribute("aria-modal", "true");
  ov.innerHTML = `
    <div class="file-lightbox-box">
      <div class="modal-head">
        <div style="display:flex;align-items:center;gap:8px;min-width:0;">
          ${svgIcon("eye", 16)}
          <h2 style="margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(file.name || "Arquivo")}</h2>
        </div>
        <div style="display:flex;gap:6px;align-items:center;">
          ${textBody ? `<button type="button" class="btn btn-sm btn-ghost" id="lbCopyBtn">${svgIcon("copy", 13)} Copiar</button>` : ""}
          <button type="button" class="icon-btn" id="lbCloseBtn" aria-label="Fechar">${svgIcon("close", 15)}</button>
        </div>
      </div>
      <div class="file-lightbox-body">
        ${imgSrc
          ? `<img src="${esc(imgSrc)}" alt="${esc(file.name || "Preview")}">`
          : textBody
            ? `<pre class="file-lightbox-pre">${esc(textBody)}</pre>`
            : `<div style="padding:28px;text-align:center;color:var(--muted);">Pré-visualização indisponível para este formato. Use "Abrir / Baixar".</div>`}
      </div>
    </div>
  `;
  document.body.appendChild(ov);

  const close = () => { ov.remove(); document.removeEventListener("keydown", onEsc); };
  const onEsc = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onEsc);
  ov.onclick = (e) => { if (e.target === ov) close(); };
  ov.querySelector("#lbCloseBtn").onclick = close;
  const copyBtn = ov.querySelector("#lbCopyBtn");
  if (copyBtn) {
    copyBtn.onclick = async () => {
      try { await navigator.clipboard.writeText(textBody); ui?.toast?.("Conteúdo copiado!"); } catch (_) {}
    };
  }
}

export function renderFiles(root, ui) {
  const proj = store.getActiveProject();
  if (!proj) return;
  root.innerHTML = `
    <div class="grid-3">
      ${(proj.files || []).map(f => {
        const origin = f.source || (f.localPath ? "Local" : "Link");
        const originClass = origin === "Chat" ? "chip-purple" : origin === "Local" ? "chip-cyan" : "chip-blue";
        const canDownload = Boolean(f.dataUrl || f.dataBase64 || f.textContent || f.localPath);
        const canPreview = Boolean(f.dataUrl || f.textContent || f.textPreview || f.localPath);
        return `
        <div class="card card-3d" data-collab-id="file-${esc(f.id)}">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:6px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
              <span class="chip chip-blue">${esc(f.category || "Arquivo")}</span>
              <span class="chip ${originClass}" title="Origem do arquivo">${esc(origin)}</span>
            </div>
            <div style="display:flex;gap:4px;">
              <button type="button" class="icon-btn" style="width:26px;height:26px;" data-fedit="${esc(f.id)}" title="Editar">${svgIcon("edit", 13)}</button>
              <button type="button" class="icon-btn" style="width:26px;height:26px;" data-fdel="${esc(f.id)}" title="Excluir">${svgIcon("trash", 13)}</button>
            </div>
          </div>
          <strong style="display:block;font-size:15px;margin-bottom:6px;word-break:break-word;">${esc(f.name)}</strong>
          ${f.localPath ? `<div class="mono" style="font-size:10.5px;color:var(--neon-cyan);margin-bottom:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${esc(f.localPath)}">${svgIcon("folder", 11)} ${esc(f.localPath)}</div>` : ""}
          <div style="font-size:12.5px;color:var(--muted);margin-bottom:12px;line-height:1.5;max-height:140px;overflow-y:auto;">
            ${f.notes ? renderRichHtml(f.notes) : esc(f.url || f.localPath || "—")}
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${canPreview ? `<button type="button" class="btn btn-sm" data-fpreview="${esc(f.id)}">${svgIcon("eye", 13)} Visualizar</button>` : ""}
            ${f.url ? `<button type="button" class="btn btn-sm btn-neon" data-fopen="${esc(f.url)}">${svgIcon("external", 13)} Abrir Link</button>` : ""}
            ${canDownload ? `<button type="button" class="btn btn-sm" data-fdown="${esc(f.id)}">${svgIcon("download", 13)} Abrir / Baixar</button>` : ""}
          </div>
        </div>
      `;
      }).join("") || `<div class="card" style="color:var(--muted);">Nenhum arquivo ou link cadastrado.</div>`}
    </div>
  `;

  root.querySelectorAll("[data-fpreview]").forEach(btn => {
    btn.onclick = () => {
      const f = (proj.files || []).find(x => x.id === btn.dataset.fpreview);
      if (f) openFileLightbox(f, ui);
    };
  });
  root.querySelectorAll("[data-fopen]").forEach(btn => {
    btn.onclick = () => {
      if (window.electronAPI?.openExternal) window.electronAPI.openExternal(btn.dataset.fopen);
      else window.open(btn.dataset.fopen, "_blank");
    };
  });
  root.querySelectorAll("[data-fdown]").forEach(btn => {
    btn.onclick = async () => {
      const f = (proj.files || []).find(x => x.id === btn.dataset.fdown);
      if (!f) return;
      if (f.localPath && window.electronAPI?.openExternal) {
        const uri = /^file:\/\//i.test(f.localPath) ? f.localPath : `file:///${f.localPath.replace(/\\/g, "/")}`;
        window.electronAPI.openExternal(uri);
        return;
      }
      if ((f.dataBase64 || f.dataUrl || f.textContent) && window.electronAPI?.saveAttachment) {
        const b64 = f.dataBase64 || (f.dataUrl && f.dataUrl.includes(",") ? f.dataUrl.split(",")[1] : "");
        const res = await window.electronAPI.saveAttachment({ name: f.name || "anexo.txt", dataBase64: b64, textContent: f.textContent || "" });
        if (res?.ok) {
          if (res.filePath) { f.localPath = res.filePath; store.save(true, true); }
          ui.toast(`Arquivo salvo: ${res.filePath || f.name}`);
        }
        return;
      }
      if (f.dataUrl || f.textContent) {
        const a = document.createElement("a");
        a.href = f.dataUrl || URL.createObjectURL(new Blob([f.textContent], { type: "text/plain;charset=utf-8;" }));
        a.download = f.name || "arquivo.txt";
        a.click();
        ui.toast(`Baixando ${f.name}...`);
      }
    };
  });
  root.querySelectorAll("[data-fedit]").forEach(btn => {
    btn.onclick = () => { const f = proj.files.find(x => x.id === btn.dataset.fedit); if (f) openNewFileModal(ui, f); };
  });
  root.querySelectorAll("[data-fdel]").forEach(btn => {
    btn.onclick = () => {
      const f = proj.files.find(x => x.id === btn.dataset.fdel);
      ui.confirmModal("Excluir Recurso?", `Mover "${f?.name || "este link"}" para a Lixeira (30 dias)?`, () => {
        store.pushUndoSnapshot?.(`Excluir recurso ${f?.name || ""}`);
        if (f) store.moveToTrash?.("files", f, f.name);
        proj.files = proj.files.filter(x => x.id !== btn.dataset.fdel);
        store.save(true);
        if (ui.toastUndo) ui.toastUndo("Recurso movido para a lixeira.");
        else ui.toast("Recurso removido.");
      });
    };
  });
}
