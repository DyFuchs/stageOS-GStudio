/**
 * STAGE//OS — Árvore de pastas de Arquivos (v1.6)
 */
import { store } from "../store.js";
import { esc, uid } from "../utils/helpers.js";
import { svgIcon } from "../utils/icons.js";

export function ensureFolders(proj) {
  if (!proj) return [];
  if (!Array.isArray(proj.fileFolders)) proj.fileFolders = [];
  proj.fileFolders.forEach(f => {
    if (!f.id) f.id = uid("fold-");
    if (f.parentId === undefined) f.parentId = null;
    if (!f.name) f.name = "Pasta";
  });
  (proj.files || []).forEach(f => {
    if (f && f.folderId === undefined) f.folderId = null;
  });
  return proj.fileFolders;
}

export function buildFolderTree(folders = []) {
  const byParent = new Map();
  folders.forEach(f => {
    const key = f.parentId || "__root";
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(f);
  });
  const build = (parentId) => (byParent.get(parentId || "__root") || [])
    .sort((a, b) => String(a.name).localeCompare(String(b.name)))
    .map(f => ({ ...f, children: build(f.id) }));
  return build(null);
}

export function getFolderPath(folders = [], folderId = null) {
  const path = [];
  let cur = folders.find(f => f.id === folderId) || null;
  let guard = 0;
  while (cur && guard++ < 12) {
    path.unshift(cur);
    cur = cur.parentId ? folders.find(f => f.id === cur.parentId) : null;
  }
  return path;
}

export function countFilesInFolder(proj, folderId) {
  return (proj.files || []).filter(f => (f.folderId || null) === folderId).length;
}

export function createFolder(proj, { name, parentId = null, color = "" }) {
  if (!proj) return null;
  ensureFolders(proj);
  const clean = String(name || "").trim();
  if (!clean) return null;
  const folder = {
    id: uid("fold-"),
    name: clean,
    parentId: folderIdOrNull(parentId),
    color: color || "",
    createdAt: Date.now()
  };
  proj.fileFolders.push(folder);
  return folder;
}

export function folderIdOrNull(id) {
  return id || null;
}

export function renameFolder(proj, folderId, name) {
  const folder = (proj?.fileFolders || []).find(f => f.id === folderId);
  if (!folder) return false;
  const clean = String(name || "").trim();
  if (!clean) return false;
  folder.name = clean;
  return true;
}

export function deleteFolder(proj, folderId) {
  if (!proj) return false;
  const folder = (proj.fileFolders || []).find(f => f.id === folderId);
  if (!folder) return false;
  const parentId = folder.parentId || null;
  (proj.fileFolders || []).forEach(f => {
    if (f.parentId === folderId) f.parentId = parentId;
  });
  (proj.files || []).forEach(f => {
    if (f.folderId === folderId) f.folderId = parentId;
  });
  proj.fileFolders = (proj.fileFolders || []).filter(f => f.id !== folderId);
  return true;
}

export function renderFolderTree(proj, activeFolderId, onSelect, { showRoot = true } = {}) {
  const folders = ensureFolders(proj);
  const tree = buildFolderTree(folders);
  const rootCount = countFilesInFolder(proj, null);

  const row = (folder, depth) => `
    <div style="display:flex;flex-direction:column;">
      <button type="button" class="file-tree-row ${activeFolderId === folder.id ? "active" : ""}" data-folder="${esc(folder.id)}"
        style="display:flex;align-items:center;gap:6px;padding:6px 8px 6px ${8 + depth * 14}px;border:0;background:${activeFolderId === folder.id ? "rgba(0,240,181,0.12)" : "transparent"};color:inherit;border-radius:7px;cursor:pointer;text-align:left;width:100%;">
        ${svgIcon("folder", 13)}
        <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;">${esc(folder.name)}</span>
        <span class="mono" style="font-size:10px;color:var(--muted);">${countFilesInFolder(proj, folder.id)}</span>
      </button>
      ${folder.children.map(c => row(c, depth + 1)).join("")}
    </div>
  `;

  const host = document.createElement("div");
  host.className = "file-tree";
  host.innerHTML = `
    ${showRoot ? `
      <button type="button" class="file-tree-row ${activeFolderId === null ? "active" : ""}" data-folder="__root"
        style="display:flex;align-items:center;gap:6px;padding:6px 8px;border:0;background:${activeFolderId === null ? "rgba(0,240,181,0.12)" : "transparent"};color:inherit;border-radius:7px;cursor:pointer;width:100%;text-align:left;margin-bottom:2px;">
        ${svgIcon("database", 13)}
        <span style="flex:1;font-size:12.5px;">Todos os arquivos</span>
        <span class="mono" style="font-size:10px;color:var(--muted);">${rootCount}</span>
      </button>
    ` : ""}
    ${tree.map(n => row(n, 0)).join("")}
    ${!tree.length ? `<div style="padding:8px;font-size:11.5px;color:var(--muted);">Nenhuma pasta ainda.</div>` : ""}
  `;
  host.querySelectorAll("[data-folder]").forEach(btn => {
    btn.onclick = () => onSelect(btn.dataset.folder === "__root" ? null : btn.dataset.folder);
  });
  return host;
}
