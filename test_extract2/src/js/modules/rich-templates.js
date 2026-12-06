/**
 * STAGE//OS Rich Text Templates Module ("Templates Rich Text")
 * Create, edit (with mountRichTextEditor), define /slash commands, categorize,
 * duplicate, preview, search/filter, and move to 30-day Trash.
 */
import { store, DEFAULT_RICH_TEMPLATES } from "../store.js";
import { esc, uid, todayLocalYMD } from "../utils/helpers.js";
import { svgIcon } from "../utils/icons.js";
import { mountRichTextEditor, renderRichHtml } from "../utils/richtext.js";
import { openFloatingWindow, closeFloatingWindow } from "../utils/window-manager.js";

const DEFAULT_TPL_CATEGORIES = ["Produção", "Operação", "Planejamento", "Técnica", "Pós-Produção", "Comercial", "Geral"];

let rtSearch = "";
let rtCat = "";

function getUi(ui) {
  return ui && typeof ui.toast === "function" ? ui : window.stageUi;
}

function ensureTemplatesList() {
  if (!Array.isArray(store.state.richTemplates)) {
    store.state.richTemplates = structuredClone(DEFAULT_RICH_TEMPLATES);
  }
  return store.state.richTemplates;
}

function normalizeSlash(raw) {
  let s = String(raw || "").trim().toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9/_-]/g, "");
  if (!s) return "";
  if (!s.startsWith("/")) s = "/" + s;
  return s.replace(/^\/+/, "/");
}

export function openRichTemplateEditor(existing = null, ui = null) {
  ui = getUi(ui);
  const list = ensureTemplatesList();
  const isEdit = Boolean(existing);

  const form = {
    name: existing?.name || "",
    slash: existing?.slash || "",
    category: existing?.category || "Produção",
    html: existing?.html || ""
  };

  const winId = isEdit ? `rtpl-${existing.id}` : `rtpl-new-${Date.now().toString(36)}`;

  openFloatingWindow({
    id: winId,
    kind: "rich-template",
    title: isEdit ? `Template: ${form.name}` : "Novo Template Rich Text",
    subtitle: form.slash ? `Atalho ${form.slash}` : "Use /comando em qualquer editor",
    icon: "templates",
    width: 640,
    height: 580,
    minWidth: 380,
    minHeight: 380,
    renderBody: (body) => {
      body.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:10px;height:100%;">
          <div class="grid-3" style="gap:8px;">
            <div class="field" style="grid-column:span 2;">
              <label>Nome do Template *</label>
              <input type="text" id="rtplName" value="${esc(form.name)}" placeholder="Ex: Ata de Reunião Técnica">
            </div>
            <div class="field">
              <label>Atalho (/comando) *</label>
              <input type="text" id="rtplSlash" class="mono" value="${esc(form.slash)}" placeholder="/ata-tecnica">
            </div>
          </div>

          <div class="field">
            <label>Categoria</label>
            <input type="text" id="rtplCat" list="rtplCatList" value="${esc(form.category)}" placeholder="Produção, Operação, Técnica...">
            <datalist id="rtplCatList">
              ${DEFAULT_TPL_CATEGORIES.map(c => `<option value="${esc(c)}">`).join("")}
            </datalist>
          </div>

          <div class="field" style="flex:1;display:flex;flex-direction:column;">
            <label>Conteúdo Rich Text (formatação, listas, checklists e @menções)</label>
            <div id="rtplEditorHost"></div>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding-top:8px;border-top:1px solid var(--border);flex-wrap:wrap;">
            <div>
              ${isEdit ? `<button type="button" class="btn btn-sm btn-danger" id="rtplDel">${svgIcon("trash", 13)} Excluir</button>` : ""}
            </div>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn btn-ghost" id="rtplCancel">Cancelar</button>
              <button type="button" class="btn btn-neon" id="rtplSave">${svgIcon("save", 13)} ${isEdit ? "Salvar Template" : "Criar Template"}</button>
            </div>
          </div>
        </div>
      `;

      mountRichTextEditor(body.querySelector("#rtplEditorHost"), {
        value: form.html,
        placeholder: "Monte seu modelo reutilizável com títulos, listas, checklists e destaques...",
        minHeight: 220,
        enableMentions: true,
        onChange: (html) => { form.html = html; }
      });

      const nameInp = body.querySelector("#rtplName");
      const slashInp = body.querySelector("#rtplSlash");
      nameInp.oninput = (e) => {
        form.name = e.target.value;
        if (!isEdit && !slashInp.dataset.touched) {
          const auto = normalizeSlash(form.name.normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
          form.slash = auto;
          slashInp.value = auto;
        }
      };
      slashInp.oninput = (e) => {
        slashInp.dataset.touched = "1";
        form.slash = e.target.value;
      };
      body.querySelector("#rtplCat").oninput = (e) => { form.category = e.target.value; };
      body.querySelector("#rtplCancel").onclick = () => closeFloatingWindow(winId);

      const delBtn = body.querySelector("#rtplDel");
      if (delBtn && isEdit) {
        delBtn.onclick = () => {
          ui.confirmModal("Mover Template para Lixeira?", `Enviar "${existing.name}" (${existing.slash}) para a lixeira (30 dias)?`, () => {
            store.pushUndoSnapshot(`Excluir template ${existing.name}`);
            store.moveToTrash("rich-template", existing, existing.name);
            store.state.richTemplates = list.filter(t => t.id !== existing.id);
            store.save(true);
            closeFloatingWindow(winId);
            if (typeof ui.toastUndo === "function") ui.toastUndo(`Template "${existing.name}" movido para a lixeira.`);
            else ui.toast(`Template "${existing.name}" movido para a lixeira.`);
          });
        };
      }

      body.querySelector("#rtplSave").onclick = () => {
        const name = form.name.trim();
        const slash = normalizeSlash(form.slash || name);
        if (!name || !slash) return ui.toast("Informe o nome e o atalho /comando.");
        const dup = list.find(t => t.id !== existing?.id && String(t.slash || "").toLowerCase() === slash.toLowerCase());
        if (dup) return ui.toast(`O atalho ${slash} já está em uso por "${dup.name}".`);

        const payload = {
          name,
          slash,
          category: form.category.trim() || "Geral",
          html: form.html || "",
          updatedAt: todayLocalYMD()
        };

        if (isEdit) {
          Object.assign(existing, payload);
        } else {
          list.unshift({ id: uid("rtpl-"), ...payload });
        }
        store.save(true);
        closeFloatingWindow(winId);
        ui.toast(isEdit ? "Template atualizado!" : `Template ${slash} criado!`);
      };
    }
  });
}

export function renderRichTemplates(root, ui) {
  ui = getUi(ui);
  const templates = ensureTemplatesList();
  const categories = [...new Set([...DEFAULT_TPL_CATEGORIES, ...templates.map(t => t.category).filter(Boolean)])];

  root.innerHTML = `
    <div class="info-banner" style="margin-bottom:12px;font-size:12.5px;">
      ${svgIcon("templates", 14)} <strong>Templates Rich Text com Atalho <span class="mono">/comando</span>:</strong>
      Digite <span class="mono">/</span> em qualquer editor de texto rico para inserir instantaneamente qualquer template abaixo.
      <div style="margin-top:4px;font-size:11.5px;color:var(--muted);">
        Variáveis dinâmicas disponíveis: <span class="mono">{{projeto}}</span>, <span class="mono">{{data}}</span>, <span class="mono">{{cidade}}</span>, <span class="mono">{{usuario}}</span>, <span class="mono">{{hoje}}</span>.
      </div>
    </div>

    <div class="toolbar" style="flex-wrap:wrap;gap:8px;">
      <div class="toolbar-group" style="flex:1 1 280px;min-width:0;">
        <input type="text" id="rtplSearch" value="${esc(rtSearch)}" placeholder="Buscar por nome, /comando ou conteúdo..." style="flex:1 1 180px;max-width:300px;">
        <select id="rtplCatFilter" style="width:auto;min-width:150px;">
          <option value="">Todas Categorias</option>
          ${categories.map(c => `<option value="${esc(c)}" ${rtCat === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
        </select>
      </div>
      <div class="toolbar-group">
        <button type="button" class="btn btn-sm" id="btnImportRichTpls" title="Importar biblioteca de templates (.json)">${svgIcon("upload", 13)} Importar JSON</button>
        <button type="button" class="btn btn-sm" id="btnExportRichTpls" title="Exportar biblioteca de templates (.json)">${svgIcon("download", 13)} Exportar JSON</button>
        <button type="button" class="btn btn-sm btn-neon" id="btnNewRichTpl">${svgIcon("plus", 13)} Novo Template</button>
      </div>
    </div>

    <div id="rtplGridHost"></div>
  `;

  const renderCards = () => {
    const q = rtSearch.trim().toLowerCase();
    const filtered = templates.filter(t => {
      if (rtCat && (t.category || "") !== rtCat) return false;
      if (q) {
        const hay = `${t.name} ${t.slash} ${t.category || ""} ${t.html || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const host = root.querySelector("#rtplGridHost");
    if (!filtered.length) {
      host.innerHTML = `<div class="card" style="text-align:center;padding:28px;color:var(--muted);">Nenhum template encontrado. Clique em "+ Novo Template" para criar o seu.</div>`;
      return;
    }

    host.innerHTML = `
      <div class="grid-3">
        ${filtered.map(t => `
          <div class="card card-3d" style="display:flex;flex-direction:column;gap:8px;margin-bottom:0;min-width:0;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
              <div style="min-width:0;">
                <strong style="font-size:14.5px;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(t.name)}</strong>
                <div style="display:flex;align-items:center;gap:6px;margin-top:4px;flex-wrap:wrap;">
                  <span class="chip chip-cyan mono" style="font-size:11px;font-weight:700;">${esc(t.slash)}</span>
                  <span class="chip" style="font-size:10.5px;">${esc(t.category || "Geral")}</span>
                </div>
              </div>
              <span class="mono" style="font-size:10.5px;color:var(--muted);flex-shrink:0;">${esc(t.updatedAt || "")}</span>
            </div>

            <div class="rt-preview-box" style="font-size:12px;line-height:1.45;padding:9px 10px;border:1px solid var(--border);border-radius:8px;background:rgba(255,255,255,0.02);max-height:130px;overflow-y:auto;">
              ${renderRichHtml(t.html || "<span style='color:var(--muted)'>Template vazio</span>")}
            </div>

            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:auto;padding-top:6px;border-top:1px solid var(--border);flex-wrap:wrap;">
              <button type="button" class="btn btn-sm btn-ghost" data-rtpl-copy="${esc(t.id)}" title="Copiar atalho /comando">${svgIcon("copy", 13)} Copiar atalho</button>
              <div style="display:flex;gap:5px;">
                <button type="button" class="btn btn-sm" data-rtpl-edit="${esc(t.id)}" title="Editar template">${svgIcon("edit", 13)} Editar</button>
                <button type="button" class="btn btn-sm" data-rtpl-dup="${esc(t.id)}" title="Duplicar template">${svgIcon("duplicate", 13)}</button>
                <button type="button" class="btn btn-sm btn-danger" data-rtpl-del="${esc(t.id)}" title="Mover para lixeira">${svgIcon("trash", 13)}</button>
              </div>
            </div>
          </div>
        `).join("")}
      </div>
    `;

    host.querySelectorAll("[data-rtpl-copy]").forEach(btn => {
      btn.onclick = async () => {
        const t = templates.find(x => x.id === btn.dataset.rtplCopy);
        if (!t) return;
        try {
          await navigator.clipboard.writeText(t.slash);
          ui.toast(`Atalho "${t.slash}" copiado!`);
        } catch {
          ui.toast(`Atalho: ${t.slash}`);
        }
      };
    });

    host.querySelectorAll("[data-rtpl-edit]").forEach(btn => {
      btn.onclick = () => {
        const t = templates.find(x => x.id === btn.dataset.rtplEdit);
        if (t) openRichTemplateEditor(t, ui);
      };
    });

    host.querySelectorAll("[data-rtpl-dup]").forEach(btn => {
      btn.onclick = () => {
        const t = templates.find(x => x.id === btn.dataset.rtplDup);
        if (!t) return;
        let slash = `${t.slash}-copia`;
        let n = 2;
        while (templates.some(x => x.slash === slash)) slash = `${t.slash}-copia-${n++}`;
        templates.unshift({
          ...structuredClone(t),
          id: uid("rtpl-"),
          name: `${t.name} (Cópia)`,
          slash,
          updatedAt: todayLocalYMD()
        });
        store.save(true);
        ui.toast(`Template duplicado como ${slash}!`);
      };
    });

    host.querySelectorAll("[data-rtpl-del]").forEach(btn => {
      btn.onclick = () => {
        const t = templates.find(x => x.id === btn.dataset.rtplDel);
        if (!t) return;
        ui.confirmModal("Mover Template para Lixeira?", `Enviar "${t.name}" (${t.slash}) para a lixeira (30 dias)?`, () => {
          store.pushUndoSnapshot(`Excluir template ${t.name}`);
          store.moveToTrash("rich-template", t, t.name);
          store.state.richTemplates = templates.filter(x => x.id !== t.id);
          closeFloatingWindow(`rtpl-${t.id}`);
          store.save(true);
          if (typeof ui.toastUndo === "function") ui.toastUndo(`Template "${t.name}" movido para a lixeira.`);
          else ui.toast(`Template "${t.name}" movido para a lixeira.`);
        });
      };
    });
  };

  root.querySelector("#rtplSearch").oninput = (e) => { rtSearch = e.target.value; renderCards(); };
  root.querySelector("#rtplCatFilter").onchange = (e) => { rtCat = e.target.value; renderCards(); };
  root.querySelector("#btnExportRichTpls").onclick = () => {
    const json = JSON.stringify(templates, null, 2);
    const blob = new Blob([json], { type: "application/json;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `stageos_templates_${todayLocalYMD()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    ui.toast(`${templates.length} template(s) exportado(s)!`);
  };

  root.querySelector("#btnImportRichTpls").onclick = () => {
    const inp = document.createElement("input");
    inp.type = "file";
    inp.accept = ".json";
    inp.onchange = async () => {
      const f = inp.files?.[0];
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        const incoming = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.templates) ? parsed.templates : []);
        if (!incoming.length) return ui.toast("Nenhum template válido encontrado no JSON.");
        let added = 0;
        for (const item of incoming) {
          if (!item?.name) continue;
          const slash = normalizeSlash(item.slash || item.name);
          if (!slash || templates.some(t => String(t.slash || "").toLowerCase() === slash.toLowerCase())) continue;
          templates.push({
            id: uid("rtpl-"),
            name: String(item.name).trim(),
            slash,
            category: String(item.category || "Geral").trim(),
            html: String(item.html || ""),
            updatedAt: todayLocalYMD()
          });
          added++;
        }
        store.save(true);
        ui.toast(`${added} novo(s) template(s) importado(s)!`);
      } catch (err) {
        ui.toast(`Erro ao ler JSON: ${err?.message || "arquivo inválido"}`);
      }
    };
    inp.click();
  };

  root.querySelector("#btnNewRichTpl").onclick = () => openRichTemplateEditor(null, ui);

  renderCards();
}
