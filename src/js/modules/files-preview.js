/**
 * STAGE//OS — Preview lateral de Arquivos (v1.6)
 * Metadados, descrição rica, tags e visualização (imagem/PDF/texto/link).
 */
import { esc } from "../utils/helpers.js";
import { svgIcon } from "../utils/icons.js";
import { renderRichHtml } from "../utils/richtext.js";

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (!n) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function fileKind(file) {
  const name = String(file?.name || "").toLowerCase();
  const mime = String(file?.mime || "");
  if (mime.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg|bmp)$/.test(name)) return "image";
  if (mime === "application/pdf" || /\.pdf$/.test(name)) return "pdf";
  if (mime.startsWith("text/") || /\.(txt|md|csv|json|log)$/.test(name)) return "text";
  if (/\.(xlsx?|ods)$/.test(name)) return "sheet";
  if (/^https?:\/\//i.test(file?.url || "")) return "link";
  return "other";
}

async function resolvePreview(file) {
  if (file.dataUrl) return { src: file.dataUrl, text: "" };
  if (file.textContent) return { src: "", text: file.textContent };
  if (file.localPath && window.electronAPI?.readLocalFile) {
    try {
      const res = await window.electronAPI.readLocalFile(file.localPath);
      if (res?.ok) return { src: res.dataUrl || "", text: res.textContent || "" };
    } catch (_) {}
  }
  if (file.url) return { src: file.url, text: "", external: true };
  return { src: "", text: "" };
}

export function renderFilePreview(host, file, { proj, ui, onChange, onClose } = {}) {
  if (!host) return;
  if (!file) {
    host.innerHTML = `<div style="padding:18px;color:var(--muted);font-size:12.5px;">Selecione um arquivo para ver os detalhes.</div>`;
    return;
  }
  const kind = fileKind(file);
  const folder = (proj?.fileFolders || []).find(f => f.id === file.folderId);
  const synced = file.syncState === "synced";
  const tags = Array.isArray(file.tags) ? file.tags : [];

  host.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:10px;height:100%;">
      <div style="display:flex;align-items:flex-start;gap:8px;">
        <div style="flex:1;min-width:0;">
          <strong style="display:block;font-size:14px;word-break:break-word;">${esc(file.name || "Arquivo")}</strong>
          <div style="font-size:11px;color:var(--muted);margin-top:2px;">${esc(file.category || "Arquivo")} • ${esc(folder?.name || "Raiz")}</div>
        </div>
        <button type="button" class="icon-btn" id="fpClose" title="Recolher preview" style="width:26px;height:26px;">${svgIcon("close", 12)}</button>
      </div>

      <div id="fpMedia" style="border:1px solid var(--border);border-radius:9px;overflow:hidden;background:rgba(0,0,0,0.35);min-height:110px;max-height:240px;display:flex;align-items:center;justify-content:center;">
        <span style="color:var(--muted);font-size:11.5px;padding:14px;">Carregando preview...</span>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:11px;">
        <div class="hub-row" style="padding:5px 7px;"><span style="color:var(--muted);">Tamanho</span><span class="mono">${esc(formatBytes(file.size || (file.dataUrl ? Math.round(file.dataUrl.length * 0.75) : 0)))}</span></div>
        <div class="hub-row" style="padding:5px 7px;"><span style="color:var(--muted);">Origem</span><span class="mono">${esc(file.source || (file.url ? "Link" : "Local"))}</span></div>
        <div class="hub-row" style="padding:5px 7px;"><span style="color:var(--muted);">Sync</span><span class="mono" style="color:${synced ? "var(--pos)" : "var(--muted)"};">${esc(file.syncState || "idle")} (${esc(file.syncPolicy || "manual")})</span></div>
        <div class="hub-row" style="padding:5px 7px;"><span style="color:var(--muted);">Dono</span><span class="mono">${esc(file.owner || "—")}</span></div>
      </div>

      <div>
        <div class="section-micro"><span>TAGS</span></div>
        <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:5px;" id="fpTags">
          ${tags.map(t => `<span class="chip chip-cyan" style="font-size:10px;gap:4px;display:inline-flex;align-items:center;">${esc(t)}
            <button type="button" data-fp-tag-del="${esc(t)}" style="background:none;border:0;color:inherit;cursor:pointer;padding:0;line-height:1;">×</button>
          </span>`).join("") || `<span style="color:var(--muted);font-size:11px;">Sem tags.</span>`}
        </div>
        <input type="text" id="fpTagInput" placeholder="Adicionar tag + Enter" style="font-size:11.5px;padding:5px 7px;">
      </div>

      <div style="flex:1;min-height:60px;overflow-y:auto;">
        <div class="section-micro"><span>DESCRIÇÃO</span></div>
        <div style="font-size:12px;line-height:1.5;color:var(--text);">${file.notes ? renderRichHtml(file.notes) : `<span style="color:var(--muted);">Sem descrição.</span>`}</div>
      </div>

      <div style="display:flex;gap:5px;flex-wrap:wrap;padding-top:7px;border-top:1px solid var(--border);">
        ${file.url ? `<button type="button" class="btn btn-sm btn-neon" id="fpOpen">${svgIcon("external", 12)} Abrir</button>` : ""}
        <button type="button" class="btn btn-sm" id="fpSync">${svgIcon("cloud", 12)} Sincronizar</button>
      </div>
    </div>
  `;

  host.querySelector("#fpClose").onclick = () => onClose?.();

  host.querySelectorAll("[data-fp-tag-del]").forEach(btn => {
    btn.onclick = () => {
      file.tags = (file.tags || []).filter(t => t !== btn.dataset.fpTagDel);
      onChange?.();
    };
  });
  const tagInput = host.querySelector("#fpTagInput");
  tagInput.onkeydown = (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const val = tagInput.value.trim();
    if (!val) return;
    file.tags = Array.from(new Set([...(file.tags || []), val]));
    tagInput.value = "";
    onChange?.();
  };

  host.querySelector("#fpOpen")?.addEventListener("click", () => {
    if (!file.url) return;
    if (window.electronAPI?.openExternal) window.electronAPI.openExternal(file.url);
    else window.open(file.url, "_blank", "noopener");
  });
  host.querySelector("#fpSync")?.addEventListener("click", async () => {
    if (window.electronAPI?.driveSyncFile) {
      const res = await window.electronAPI.driveSyncFile({ id: file.id, name: file.name, url: file.url });
      if (res?.ok) {
        file.syncState = "synced";
        file.syncedAt = Date.now();
        ui?.toast?.("Arquivo sincronizado.");
      } else {
        ui?.toast?.(res?.reason || "Falha ao sincronizar.");
      }
    } else {
      file.syncState = "local-only";
      ui?.toast?.("Sincronização em nuvem indisponível — conecte o Google Drive.");
    }
    onChange?.();
  });

  const media = host.querySelector("#fpMedia");
  resolvePreview(file).then(({ src, text, external }) => {
    if (kind === "image" && src) {
      media.innerHTML = `<img src="${esc(src)}" alt="${esc(file.name)}" style="max-width:100%;max-height:238px;object-fit:contain;">`;
    } else if (kind === "pdf" && src && !external) {
      media.innerHTML = `<iframe src="${esc(src)}" title="${esc(file.name)}" style="width:100%;height:238px;border:0;background:#fff;"></iframe>`;
    } else if (text) {
      media.innerHTML = `<pre style="margin:0;padding:9px;font-size:10.5px;line-height:1.45;width:100%;max-height:238px;overflow:auto;white-space:pre-wrap;">${esc(text.slice(0, 6000))}</pre>`;
    } else if (src) {
      media.innerHTML = `<img src="${esc(src)}" alt="${esc(file.name)}" style="max-width:100%;max-height:238px;object-fit:contain;" onerror="this.parentNode.innerHTML='<span style=&quot;color:var(--muted);font-size:11.5px;padding:14px;&quot;>Prévia externa indisponível.</span>'">`;
    } else {
      media.innerHTML = `<span style="color:var(--muted);font-size:11.5px;padding:14px;text-align:center;">Prévia indisponível para este formato.<br>Use "Abrir" ou sincronize o arquivo.</span>`;
    }
  });
}
