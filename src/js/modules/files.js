/**
 * STAGE//OS — Arquivos (v1.6)
 * Pastas (árvore), visões grade/lista/colunas estilo Finder, busca e filtros,
 * seleção múltipla, colagem/upload, políticas de sincronização (manual/auto/off),
 * preview lateral colapsado com metadados, descrição e tags, e sync Google Drive.
 */
import { store } from "../store.js";
import { esc, uid, todayLocalYMD } from "../utils/helpers.js";
import { svgIcon } from "../utils/icons.js";
import { mountRichTextEditor, renderRichHtml } from "../utils/richtext.js";
import { openFloatingWindow, closeFloatingWindow } from "../utils/window-manager.js";
import {
  ensureFolders,
  createFolder,
  deleteFolder,
  getFolderPath,
  renderFolderTree,
  countFilesInFolder
} from "./files-tree.js";
import { renderFilePreview, fileKind, formatBytes } from "./files-preview.js";

const FILE_CATEGORIES = ["Drive / Nuvem", "Contrato / Jurídico", "Rider / Planta", "Bilheteria", "Mídia / Design", "Planilha", "Documento", "Outro"];

let viewMode = "grid";
let activeFolderId = null;
let selectedIds = new Set();
let previewId = null;
let previewOpen = true;
let fileSearch = "";
let catFilter = "";
let syncFilter = "";
let sortBy = "name";
let autoSyncRan = false;

function getProj() {
  return store.getActiveProject();
}

function filesOf(proj) {
  return Array.isArray(proj?.files) ? proj.files : [];
}

function currentFolderFiles(proj) {
  return filesOf(proj).filter(f => (f.folderId || null) === (activeFolderId || null));
}

function filteredFiles(proj) {
  const q = fileSearch.trim().toLowerCase();
  let list = activeFolderId === null && viewMode === "search-all"
    ? filesOf(proj)
    : currentFolderFiles(proj);
  if (q) list = list.filter(f => `${f.name} ${f.category} ${(f.tags || []).join(" ")} ${f.url || ""}`.toLowerCase().includes(q));
  if (catFilter) list = list.filter(f => (f.category || "") === catFilter);
  if (syncFilter) list = list.filter(f => (f.syncPolicy || "manual") === syncFilter || (f.syncState || "") === syncFilter);
  const sorted = [...list];
  if (sortBy === "date") sorted.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  else if (sortBy === "size") sorted.sort((a, b) => (b.size || 0) - (a.size || 0));
  else sorted.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return sorted;
}

function setSelection(ids) {
  selectedIds = new Set(ids);
}

function toggleSelection(id) {
  if (selectedIds.has(id)) selectedIds.delete(id);
  else selectedIds.add(id);
}

function ensureFileDefaults(f) {
  if (!f) return f;
  if (!Array.isArray(f.tags)) f.tags = [];
  if (!f.syncPolicy) f.syncPolicy = "manual";
  if (!f.syncState) f.syncState = "idle";
  if (f.folderId === undefined) f.folderId = null;
  return f;
}

async function saveAttachmentInMain(file) {
  if (!window.electronAPI?.attachmentSave) return null;
  try {
    const buf = await file.arrayBuffer();
    let binary = "";
    const bytes = new Uint8Array(buf);
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    const dataBase64 = btoa(binary);
    const res = await window.electronAPI.attachmentSave({
      name: file.name,
      mime: file.type || "application/octet-stream",
      dataBase64
    });
    return res?.ok ? res : null;
  } catch (err) {
    console.warn("[files] attachmentSave falhou:", err?.message || err);
    return null;
  }
}

async function importLocalFiles(fileList, ui, folderId = activeFolderId) {
  const proj = getProj();
  if (!proj) return;
  proj.files = proj.files || [];
  let added = 0;
  for (const file of Array.from(fileList || [])) {
    const saved = await saveAttachmentInMain(file);
    const entry = {
      id: uid("FL"),
      name: file.name,
      category: /\.(png|jpe?g|gif|webp)$/i.test(file.name) ? "Mídia / Design" : (/\.pdf$/i.test(file.name) ? "Documento" : "Arquivo"),
      url: "",
      notes: "",
      folderId: folderId || null,
      tags: [],
      size: file.size || 0,
      mime: file.type || "",
      source: "Local",
      owner: store.session.name,
      createdAt: Date.now(),
      syncPolicy: "manual",
      syncState: saved ? "local-only" : "idle"
    };
    if (saved) {
      entry.attachmentId = saved.id;
      entry.localPath = saved.filePath || "";
    } else if (file.size <= 2 * 1024 * 1024) {
      entry.dataUrl = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => resolve("");
        reader.readAsDataURL(file);
      });
    } else {
      ui?.toast?.(`${file.name}: arquivo grande demais sem armazenamento local.`);
      continue;
    }
    proj.files.unshift(entry);
    added++;
  }
  if (added) {
    store.save(true);
    ui?.toast?.(`${added} arquivo(s) adicionado(s).`);
  }
}

export function openNewFileModal(ui, existing = null) {
  const proj = getProj();
  if (!proj) return;
  const uiCtx = ui || window.stageUi;
  const isEdit = Boolean(existing);
  const winId = isEdit ? `file-${existing.id}` : `file-new-${Date.now().toString(36)}`;
  ensureFolders(proj);
  ensureFileDefaults(existing);

  let notesHtml = existing?.notes || "";
  let rtEditor = null;
  let pendingAttachment = null;
  let folderId = existing?.folderId || activeFolderId || null;

  openFloatingWindow({
    id: winId,
    kind: "files",
    title: isEdit ? `Arquivo: ${existing.name}` : "Novo Arquivo / Link",
    subtitle: existing?.category || "Drive / Nuvem",
    icon: "files",
    accent: "var(--neon-blue)",
    width: 600,
    height: 600,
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
              ${FILE_CATEGORIES.map(c => `<option ${(existing?.category || "Drive / Nuvem") === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
            </select>
          </div>
          <div class="field"><label>Pasta</label>
            <select id="mFileFolder">
              <option value="">Raiz</option>
              ${(proj.fileFolders || []).map(f => `<option value="${esc(f.id)}" ${folderId === f.id ? "selected" : ""}>${esc(f.name)}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="field"><label>URL (opcional)</label><input type="url" id="mFileUrl" value="${esc(existing?.url || "")}" placeholder="https://drive.google.com/..."></div>
        <div class="grid-2">
          <div class="field"><label>Tags (vírgula)</label><input type="text" id="mFileTags" value="${esc((existing?.tags || []).join(", "))}" placeholder="rider, palco, 2027"></div>
          <div class="field"><label>Sincronização</label>
            <select id="mFileSync">
              <option value="manual" ${(existing?.syncPolicy || "manual") === "manual" ? "selected" : ""}>Manual</option>
              <option value="auto" ${existing?.syncPolicy === "auto" ? "selected" : ""}>Automática</option>
              <option value="off" ${existing?.syncPolicy === "off" ? "selected" : ""}>Desligada</option>
            </select>
          </div>
        </div>
        <div class="field">
          <label>Anexar arquivo do computador</label>
          <input type="file" id="mFileUpload" style="font-size:12px;">
          <div id="mFileUploadInfo" style="font-size:11px;color:var(--muted);margin-top:3px;">
            ${existing?.localPath ? `Anexo atual: ${esc(existing.localPath)}` : "O arquivo é salvo localmente e sai do estado sincronizado."}
          </div>
        </div>
        <div class="field" style="flex:1;display:flex;flex-direction:column;">
          <label>Descrição & Detalhes</label>
          <div id="mFileNotesMount"></div>
        </div>
        <div style="display:flex;justify-content:space-between;gap:8px;margin-top:auto;padding-top:8px;border-top:1px solid var(--border);">
          ${isEdit ? `<button type="button" class="btn btn-danger btn-sm" id="mDelFile">${svgIcon("trash", 13)} Excluir</button>` : `<span></span>`}
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn btn-ghost btn-sm" id="mCancel">Cancelar</button>
            <button type="button" class="btn btn-neon btn-sm" id="mSaveFile">${isEdit ? "Salvar Alterações" : "Salvar"}</button>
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
        minHeight: 160,
        collabId: `file-notes-${existing?.id || "new"}`,
        enableMentions: true,
        onChange: (html) => { notesHtml = html; }
      });

      body.querySelector("#mFileUpload").onchange = (e) => {
        pendingAttachment = e.target.files?.[0] || null;
        body.querySelector("#mFileUploadInfo").textContent = pendingAttachment
          ? `Selecionado: ${pendingAttachment.name} (${formatBytes(pendingAttachment.size)})`
          : "Nenhum arquivo selecionado.";
      };

      body.querySelector("#mCancel").onclick = () => closeFloatingWindow(winId);
      const delBtn = body.querySelector("#mDelFile");
      if (delBtn) {
        delBtn.onclick = () => {
          uiCtx?.confirmModal("Excluir Recurso?", `Mover "${existing.name}" para a Lixeira (30 dias)?`, () => {
            store.pushUndoSnapshot?.(`Excluir recurso ${existing.name}`);
            store.moveToTrash?.("file", existing, existing.name);
            proj.files = filesOf(proj).filter(x => x.id !== existing.id);
            closeFloatingWindow(winId);
            store.save(true);
            if (uiCtx?.toastUndo) uiCtx.toastUndo("Recurso movido para a lixeira.");
            else uiCtx?.toast("Recurso removido.");
            if (previewId === existing.id) previewId = null;
          });
        };
      }

      body.querySelector("#mSaveFile").onclick = async () => {
        const name = nameInp.value.trim();
        if (!name) return uiCtx?.toast("Informe o nome do recurso.");
        const finalNotes = rtEditor ? rtEditor.getHtml() : notesHtml;
        const data = {
          name,
          category: body.querySelector("#mFileCat").value,
          folderId: body.querySelector("#mFileFolder").value || null,
          url: body.querySelector("#mFileUrl").value.trim(),
          tags: body.querySelector("#mFileTags").value.split(",").map(s => s.trim()).filter(Boolean),
          syncPolicy: body.querySelector("#mFileSync").value,
          notes: finalNotes,
          owner: existing?.owner || store.session.name
        };

        if (pendingAttachment) {
          const saved = await saveAttachmentInMain(pendingAttachment);
          if (saved) {
            data.attachmentId = saved.id;
            data.localPath = saved.filePath || "";
            data.size = pendingAttachment.size;
            data.mime = pendingAttachment.type || "";
            data.syncState = "local-only";
            delete data.dataUrl;
          } else if (pendingAttachment.size <= 2 * 1024 * 1024) {
            data.dataUrl = await new Promise((resolve) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result || ""));
              reader.onerror = () => resolve("");
              reader.readAsDataURL(pendingAttachment);
            });
            data.size = pendingAttachment.size;
            data.mime = pendingAttachment.type || "";
          } else {
            uiCtx?.toast("Arquivo grande demais para anexar sem armazenamento local.");
            return;
          }
        }

        if (isEdit) {
          Object.assign(existing, data);
        } else {
          proj.files = proj.files || [];
          proj.files.unshift({
            id: uid("FL"),
            createdAt: Date.now(),
            source: data.url ? "Link" : "Local",
            syncState: data.syncState || "idle",
            ...data
          });
        }
        closeFloatingWindow(winId);
        store.save(true);
        uiCtx?.toast(isEdit ? "Arquivo/Link atualizado!" : "Arquivo/Link adicionado!");
      };
    }
  });
}

async function openFilePreviewWindow(file, ui) {
  if (!file) return;
  openFloatingWindow({
    id: `file-preview-${file.id}`,
    kind: "files",
    title: file.name || "Arquivo",
    subtitle: file.category || "Arquivo",
    icon: "files",
    width: 760,
    height: 620,
    renderBody: (body) => {
      body.innerHTML = `<div id="fpWinHost" style="height:100%;"></div>`;
      renderFilePreview(body.querySelector("#fpWinHost"), file, {
        proj: getProj(),
        ui,
        onChange: () => { store.save(true, true); },
        onClose: () => closeFloatingWindow(`file-preview-${file.id}`)
      });
    }
  });
}

function renderToolbar(proj, ui) {
  return `
    <div class="toolbar" style="flex-wrap:wrap;gap:8px;align-items:center;">
      <div class="toolbar-group" style="flex:1 1 280px;min-width:0;">
        <input type="text" id="fileSearch" value="${esc(fileSearch)}" placeholder="Buscar por nome, tag, categoria..." style="flex:1 1 170px;max-width:280px;">
        <select id="fileCatFilter" style="width:auto;min-width:130px;">
          <option value="">Categorias</option>
          ${FILE_CATEGORIES.map(c => `<option value="${esc(c)}" ${catFilter === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
        </select>
        <select id="fileSyncFilter" style="width:auto;min-width:120px;">
          <option value="">Sync</option>
          <option value="manual" ${syncFilter === "manual" ? "selected" : ""}>Manual</option>
          <option value="auto" ${syncFilter === "auto" ? "selected" : ""}>Automática</option>
          <option value="off" ${syncFilter === "off" ? "selected" : ""}>Desligada</option>
          <option value="synced" ${syncFilter === "synced" ? "selected" : ""}>Sincronizados</option>
        </select>
        <select id="fileSort" style="width:auto;min-width:110px;">
          <option value="name" ${sortBy === "name" ? "selected" : ""}>Nome</option>
          <option value="date" ${sortBy === "date" ? "selected" : ""}>Data</option>
          <option value="size" ${sortBy === "size" ? "selected" : ""}>Tamanho</option>
        </select>
      </div>
      <div class="toolbar-group">
        <div class="seg-control" style="gap:2px;">
          <button type="button" class="seg-btn ${viewMode === "grid" ? "active" : ""}" data-fview="grid" title="Grade">${svgIcon("grid", 13)}</button>
          <button type="button" class="seg-btn ${viewMode === "list" ? "active" : ""}" data-fview="list" title="Lista">${svgIcon("menu", 13)}</button>
          <button type="button" class="seg-btn ${viewMode === "columns" ? "active" : ""}" data-fview="columns" title="Colunas">${svgIcon("columns", 13)}</button>
        </div>
      </div>
      <div class="toolbar-group">
        <button type="button" class="btn btn-sm" id="btnNewFolder">${svgIcon("folder", 13)} Pasta</button>
        <button type="button" class="btn btn-sm" id="btnUploadFile">${svgIcon("upload", 13)} Enviar</button>
        <button type="button" class="btn btn-sm" id="btnDrive">${svgIcon("cloud", 13)} Drive</button>
        <button type="button" class="btn btn-sm btn-neon" id="btnNewFile">${svgIcon("plus", 13)} Novo</button>
      </div>
    </div>
  `;
}

function renderBreadcrumb(proj, ui) {
  ensureFolders(proj);
  const path = getFolderPath(proj.fileFolders, activeFolderId);
  return `
    <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;font-size:12px;margin:4px 0 8px;">
      <button type="button" class="btn btn-sm btn-ghost" data-fcrumb="__root" style="padding:2px 7px;">${svgIcon("database", 12)} Arquivos</button>
      ${path.map((f, idx) => `
        <span style="color:var(--muted);">/</span>
        <button type="button" class="btn btn-sm btn-ghost" data-fcrumb="${esc(f.id)}" style="padding:2px 7px;">${esc(f.name)}</button>
      `).join("")}
      <span style="flex:1;"></span>
      <span class="mono" style="font-size:10.5px;color:var(--muted);">${countFilesInFolder(proj, activeFolderId)} item(ns) nesta pasta</span>
      ${selectedIds.size ? `<span class="chip chip-cyan" style="font-size:10.5px;">${selectedIds.size} selecionado(s)</span>` : ""}
    </div>
  `;
}

function fileRow(f, ui, { compact = false } = {}) {
  ensureFileDefaults(f);
  const isSel = selectedIds.has(f.id);
  const kind = fileKind(f);
  const icon = kind === "image" ? "image" : kind === "pdf" ? "file-text" : kind === "link" ? "link" : "file";
  const syncChip = f.syncState === "synced"
    ? `<span class="chip chip-cyan" style="font-size:9.5px;" title="Sincronizado">${svgIcon("cloud", 10)} sync</span>`
    : f.syncPolicy === "auto"
      ? `<span class="chip" style="font-size:9.5px;" title="Sincronização automática">auto</span>`
      : "";
  if (compact || viewMode === "list" || viewMode === "columns") {
    return `
      <div class="file-list-row ${isSel ? "selected" : ""}" data-file-row="${esc(f.id)}"
        style="display:flex;align-items:center;gap:9px;padding:7px 8px;border-bottom:1px solid var(--border);cursor:pointer;background:${isSel ? "rgba(0,240,181,0.1)" : "transparent"};">
        <span style="color:var(--neon-cyan);display:inline-flex;">${svgIcon(icon, 14)}</span>
        <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;">${esc(f.name)}</span>
        ${syncChip}
        <span class="mono" style="font-size:10px;color:var(--muted);min-width:52px;text-align:right;">${esc(formatBytes(f.size))}</span>
        <button type="button" class="icon-btn" data-fedit="${esc(f.id)}" title="Editar" style="width:24px;height:24px;">${svgIcon("edit", 11)}</button>
      </div>
    `;
  }
  return `
    <div class="card card-3d ${isSel ? "selected" : ""}" data-file-row="${esc(f.id)}" data-collab-id="file-${esc(f.id)}"
      style="margin-bottom:0;display:flex;flex-direction:column;gap:7px;padding:11px;cursor:pointer;border-color:${isSel ? "var(--neon-cyan)" : "var(--border)"};">
      <div style="display:flex;align-items:flex-start;gap:7px;">
        <span style="color:var(--neon-cyan);display:inline-flex;margin-top:1px;">${svgIcon(icon, 15)}</span>
        <strong style="flex:1;font-size:13px;word-break:break-word;">${esc(f.name)}</strong>
        <button type="button" class="icon-btn" data-fedit="${esc(f.id)}" title="Editar" style="width:24px;height:24px;">${svgIcon("edit", 11)}</button>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:4px;">
        <span class="chip chip-blue" style="font-size:9.5px;">${esc(f.category || "Arquivo")}</span>
        ${syncChip}
        ${(f.tags || []).slice(0, 3).map(t => `<span class="chip" style="font-size:9.5px;">${esc(t)}</span>`).join("")}
      </div>
      <div style="font-size:11px;color:var(--muted);">${esc(formatBytes(f.size))} • ${esc(f.owner || "—")}</div>
    </div>
  `;
}

async function syncFiles(files, ui, { force = false } = {}) {
  const proj = getProj();
  if (!proj || !files.length) return;
  const targets = files.filter(f => force || f.syncPolicy !== "off");
  if (!targets.length) {
    ui?.toast?.("Nenhum arquivo elegível para sincronizar (política desligada).");
    return;
  }
  const useDrive = Boolean(window.electronAPI?.driveSyncFile);
  let okCount = 0;
  for (const f of targets) {
    ensureFileDefaults(f);
    f.syncState = "syncing";
    store.save(false, true);
    let ok = false;
    if (useDrive) {
      try {
        const res = await window.electronAPI.driveSyncFile({ id: f.id, name: f.name, url: f.url, attachmentId: f.attachmentId || null });
        ok = Boolean(res?.ok);
        if (!ok && res?.reason) console.warn("[files sync]", res.reason);
      } catch (err) {
        console.warn("[files sync]", err?.message || err);
      }
    } else {
      // Sem Drive conectado: copia o anexo para o diretório local de sync (fila local).
      if (window.electronAPI?.attachmentSave && (f.dataUrl || f.textContent)) {
        try {
          const res = await window.electronAPI.attachmentSave({
            name: `${f.name}.sync`,
            textContent: f.textContent || "",
            dataBase64: f.dataUrl && f.dataUrl.includes(",") ? f.dataUrl.split(",")[1] : ""
          });
          ok = Boolean(res?.ok);
        } catch (_) {}
      } else {
        ok = true;
      }
    }
    f.syncState = ok ? "synced" : "error";
    f.syncedAt = ok ? Date.now() : f.syncedAt;
    if (ok) okCount++;
  }
  store.save(true, true);
  ui?.toast?.(`${okCount}/${targets.length} arquivo(s) sincronizado(s)${useDrive ? " com o Drive" : " localmente"}.`);
}

async function connectDrive(ui) {
  if (!window.electronAPI?.driveConnect) {
    ui?.openModal?.("Google Drive", `
      <div class="info-banner">A sincronização com o Google Drive só funciona no aplicativo desktop (Electron). No navegador, use "Enviar" para anexar arquivos localmente.</div>
    `, (body) => {
      body.insertAdjacentHTML("beforeend", `<div style="display:flex;justify-content:flex-end;"><button class="btn btn-neon" id="dvOk">Entendi</button></div>`);
      body.querySelector("#dvOk").onclick = () => ui.closeModal();
    });
    return;
  }
  const res = await window.electronAPI.driveConnect();
  if (res?.ok) ui?.toast?.("Google Drive conectado!");
  else if (res?.needsSetup) {
    ui?.openModal?.("Configurar Google Drive", `
      <div class="info-banner">Para conectar, crie um OAuth Client (tipo "Desktop") no Google Cloud e informe o Client ID e o Secret no arquivo de configuração do app.</div>
      <div style="font-size:12px;color:var(--muted);line-height:1.6;">
        1. <strong>Google Cloud Console</strong> → APIs &amp; Services → Credentials.<br>
        2. Crie <strong>OAuth client ID</strong> do tipo <strong>Desktop app</strong>.<br>
        3. Adicione <span class="mono">http://127.0.0.1:4788/oauth2/callback</span> como redirect.<br>
        4. Salve em <span class="mono">Configurações → Google Drive</span>.<br>
        Escopo usado: <span class="mono">drive.file</span> (só arquivos criados pelo app).
      </div>
    `, (body) => {
      body.insertAdjacentHTML("beforeend", `<div style="display:flex;justify-content:flex-end;"><button class="btn btn-neon" id="dvOk">Fechar</button></div>`);
      body.querySelector("#dvOk").onclick = () => ui.closeModal();
    });
  } else {
    ui?.toast?.(res?.reason || "Não foi possível conectar ao Drive.");
  }
}

export function renderFiles(root, ui) {
  const proj = getProj();
  if (!proj) return;
  ensureFolders(proj);
  filesOf(proj).forEach(ensureFileDefaults);

  const files = filteredFiles(proj);
  if (previewId && !filesOf(proj).some(f => f.id === previewId)) previewId = null;
  if (!previewId && files.length && previewOpen) previewId = files[0].id;
  const previewFile = filesOf(proj).find(f => f.id === previewId) || null;

  root.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:2px;">
      ${renderToolbar(proj, ui)}
      ${renderBreadcrumb(proj, ui)}
      <div class="files-main" style="display:grid;grid-template-columns:${viewMode === "columns" ? "210px minmax(0,1fr)" : "minmax(0,1fr)"} ${previewOpen && previewFile ? "minmax(240px,310px)" : "0px"};gap:12px;align-items:start;">
        <div id="filesTreeCol" style="${viewMode === "columns" ? "" : "display:none;"}"></div>
        <div style="min-width:0;">
          <div id="filesListHost"></div>
        </div>
        <div id="filesPreviewPane" style="${previewOpen && previewFile ? "" : "display:none;"}position:sticky;top:10px;border:1px solid var(--border);border-radius:12px;padding:11px;background:rgba(255,255,255,0.02);max-height:calc(100vh - 220px);overflow-y:auto;"></div>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:10px;padding-top:8px;border-top:1px solid var(--border);">
        <div style="font-size:11.5px;color:var(--muted);">
          ${files.length} item(ns) • ${filesOf(proj).filter(f => f.syncState === "synced").length} sincronizado(s)
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm" id="btnSyncSelected" ${selectedIds.size ? "" : "disabled"}>${svgIcon("cloud", 12)} Sincronizar ${selectedIds.size || ""}</button>
          <button type="button" class="btn btn-sm" id="btnSyncAll">${svgIcon("refresh", 12)} Sincronizar pasta</button>
          <button type="button" class="btn btn-sm btn-ghost" id="btnTogglePreview">${svgIcon("eye", 12)} ${previewOpen ? "Ocultar preview" : "Mostrar preview"}</button>
        </div>
      </div>
    </div>

    <input type="file" id="fileUploadInput" multiple style="display:none;">
  `;

  const listHost = root.querySelector("#filesListHost");
  if (!files.length) {
    listHost.innerHTML = `
      <div class="card" style="text-align:center;padding:30px;color:var(--muted);">
        ${svgIcon("files", 26)}
        <div style="margin-top:8px;font-size:13px;">Nenhum arquivo nesta pasta.</div>
        <div style="display:flex;gap:8px;justify-content:center;margin-top:10px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm btn-neon" id="emptyNewFile">${svgIcon("plus", 12)} Novo arquivo/link</button>
          <button type="button" class="btn btn-sm" id="emptyUpload">${svgIcon("upload", 12)} Enviar arquivo</button>
        </div>
      </div>
    `;
    listHost.querySelector("#emptyNewFile")?.addEventListener("click", () => openNewFileModal(ui));
    listHost.querySelector("#emptyUpload")?.addEventListener("click", () => root.querySelector("#fileUploadInput")?.click());
  } else if (viewMode === "grid") {
    listHost.innerHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px;">${files.map(f => fileRow(f, ui)).join("")}</div>`;
  } else {
    listHost.innerHTML = `<div style="border:1px solid var(--border);border-radius:10px;overflow:hidden;">${files.map(f => fileRow(f, ui, { compact: true })).join("")}</div>`;
  }

  if (viewMode === "columns") {
    const treeHost = root.querySelector("#filesTreeCol");
    treeHost.innerHTML = `<div class="card" style="margin-bottom:0;padding:7px;"><div class="section-micro"><span>PASTAS</span></div></div>`;
    treeHost.querySelector(".card").appendChild(renderFolderTree(proj, activeFolderId, (id) => {
      activeFolderId = id;
      selectedIds.clear();
      previewId = null;
      renderFiles(root, ui);
    }));
  }

  if (previewOpen && previewFile) {
    renderFilePreview(root.querySelector("#filesPreviewPane"), previewFile, {
      proj,
      ui,
      onChange: () => {
        store.save(true, true);
        renderFiles(root, ui);
      },
      onClose: () => {
        previewOpen = false;
        renderFiles(root, ui);
      }
    });
  }

  // Interactions
  root.querySelectorAll("[data-file-row]").forEach(row => {
    row.addEventListener("click", (e) => {
      const id = row.dataset.fileRow;
      if (e.shiftKey || e.metaKey || e.ctrlKey) toggleSelection(id);
      else setSelection([id]);
      previewId = id;
      if (!previewOpen) previewOpen = true;
      renderFiles(root, ui);
    });
    row.addEventListener("dblclick", () => {
      const f = filesOf(proj).find(x => x.id === row.dataset.fileRow);
      if (f) openFilePreviewWindow(f, ui);
    });
  });
  root.querySelectorAll("[data-fedit]").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const f = filesOf(proj).find(x => x.id === btn.dataset.fedit);
      if (f) openNewFileModal(ui, f);
    };
  });
  root.querySelectorAll("[data-fview]").forEach(btn => {
    btn.onclick = () => {
      viewMode = btn.dataset.fview;
      renderFiles(root, ui);
    };
  });
  root.querySelectorAll("[data-fcrumb]").forEach(btn => {
    btn.onclick = () => {
      activeFolderId = btn.dataset.fcrumb === "__root" ? null : btn.dataset.fcrumb;
      selectedIds.clear();
      previewId = null;
      renderFiles(root, ui);
    };
  });

  const searchInput = root.querySelector("#fileSearch");
  searchInput.oninput = () => {
    fileSearch = searchInput.value;
    renderFiles(root, ui);
    const next = root.querySelector("#fileSearch");
    if (next) { next.focus(); next.setSelectionRange(next.value.length, next.value.length); }
  };
  root.querySelector("#fileCatFilter").onchange = (e) => { catFilter = e.target.value; renderFiles(root, ui); };
  root.querySelector("#fileSyncFilter").onchange = (e) => { syncFilter = e.target.value; renderFiles(root, ui); };
  root.querySelector("#fileSort").onchange = (e) => { sortBy = e.target.value; renderFiles(root, ui); };

  root.querySelector("#btnNewFile").onclick = () => openNewFileModal(ui);
  root.querySelector("#btnNewFolder").onclick = () => {
    ui.openModal("Nova Pasta", `
      <div class="field"><label>Nome da pasta</label><input type="text" id="foldName" placeholder="Ex: Riders 2027"></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
        <button class="btn btn-ghost" id="foldCancel">Cancelar</button>
        <button class="btn btn-neon" id="foldSave">${svgIcon("folder", 13)} Criar pasta</button>
      </div>
    `, (body) => {
      body.querySelector("#foldCancel").onclick = () => ui.closeModal();
      const save = () => {
        const name = body.querySelector("#foldName").value.trim();
        if (!name) return ui.toast("Informe o nome da pasta.");
        createFolder(proj, { name, parentId: activeFolderId });
        store.save(true);
        ui.closeModal();
        ui.toast(`Pasta "${name}" criada.`);
        renderFiles(root, ui);
      };
      body.querySelector("#foldSave").onclick = save;
      body.querySelector("#foldName").addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });
      setTimeout(() => body.querySelector("#foldName")?.focus(), 60);
    });
  };
  root.querySelector("#btnUploadFile").onclick = () => root.querySelector("#fileUploadInput")?.click();
  root.querySelector("#btnDrive").onclick = () => connectDrive(ui);
  root.querySelector("#btnTogglePreview").onclick = () => {
    previewOpen = !previewOpen;
    renderFiles(root, ui);
  };
  root.querySelector("#btnSyncSelected").onclick = () => {
    const targets = filesOf(proj).filter(f => selectedIds.has(f.id));
    syncFiles(targets, ui, { force: true });
  };
  root.querySelector("#btnSyncAll").onclick = () => syncFiles(files, ui);

  const upload = root.querySelector("#fileUploadInput");
  upload.onchange = async () => {
    if (!upload.files?.length) return;
    await importLocalFiles(upload.files, ui);
    upload.value = "";
    renderFiles(root, ui);
  };

  // Sincronização automática (uma vez por montagem)
  if (!autoSyncRan) {
    autoSyncRan = true;
    const autoFiles = filesOf(proj).filter(f => f.syncPolicy === "auto" && f.syncState !== "synced");
    if (autoFiles.length) {
      setTimeout(() => syncFiles(autoFiles, ui), 1200);
    }
  }
}

export function openFolderManager(ui) {
  const proj = getProj();
  if (!proj) return;
  ensureFolders(proj);
  ui.openModal("Gerenciar Pastas", `
    <div style="display:flex;flex-direction:column;gap:6px;max-height:340px;overflow-y:auto;">
      ${(proj.fileFolders || []).map(f => `
        <div style="display:flex;align-items:center;gap:7px;padding:6px 8px;border:1px solid var(--border);border-radius:8px;">
          ${svgIcon("folder", 13)}
          <span style="flex:1;">${esc(f.name)}</span>
          <span class="mono" style="font-size:10px;color:var(--muted);">${countFilesInFolder(proj, f.id)}</span>
          <button type="button" class="icon-btn" data-rename-folder="${esc(f.id)}" style="width:24px;height:24px;">${svgIcon("edit", 11)}</button>
          <button type="button" class="icon-btn" data-del-folder="${esc(f.id)}" style="width:24px;height:24px;">${svgIcon("trash", 11)}</button>
        </div>
      `).join("") || `<div style="color:var(--muted);font-size:12.5px;">Nenhuma pasta criada.</div>`}
    </div>
  `, (body) => {
    body.querySelectorAll("[data-rename-folder]").forEach(btn => {
      btn.onclick = () => {
        const folder = proj.fileFolders.find(f => f.id === btn.dataset.renameFolder);
        if (!folder) return;
        const name = window.prompt("Novo nome da pasta:", folder.name);
        if (!name) return;
        folder.name = name.trim() || folder.name;
        store.save(true);
        ui.closeModal();
        ui.toast("Pasta renomeada.");
      };
    });
    body.querySelectorAll("[data-del-folder]").forEach(btn => {
      btn.onclick = () => {
        const folder = proj.fileFolders.find(f => f.id === btn.dataset.delFolder);
        if (!folder) return;
        ui.confirmModal("Excluir pasta?", `Mover "${folder.name}" e seu conteúdo para a pasta superior?`, () => {
          deleteFolder(proj, folder.id);
          if (activeFolderId === folder.id) activeFolderId = null;
          store.save(true);
          ui.closeModal();
          ui.toast("Pasta removida (itens preservados).");
        });
      };
    });
  });
}
