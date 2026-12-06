/**
 * STAGE//OS — Templates (v1.6)
 * Hub único com sub-abas: Tarefas, Financeiro, Calendário, Atas & Textos,
 * Tags, Pessoal e Equipe. Rich text templates mantêm o atalho /comando.
 */
import { store, DEFAULT_RICH_TEMPLATES, DEFAULT_TEMPLATE_BUNDLES } from "../store.js";
import { esc, uid, todayLocalYMD, fmtBRL } from "../utils/helpers.js";
import { svgIcon } from "../utils/icons.js";
import { mountRichTextEditor, renderRichHtml } from "../utils/richtext.js";
import { openFloatingWindow, closeFloatingWindow } from "../utils/window-manager.js";

const DEFAULT_TPL_CATEGORIES = ["Produção", "Operação", "Planejamento", "Técnica", "Pós-Produção", "Comercial", "Geral", "Pessoal", "Equipe"];

const HUB_TABS = [
  { id: "task", label: "Tarefas", icon: "tasks" },
  { id: "finance", label: "Financeiro", icon: "finance" },
  { id: "calendar", label: "Calendário", icon: "calendar" },
  { id: "text", label: "Atas & Textos", icon: "notes" },
  { id: "tagset", label: "Tags", icon: "tags" },
  { id: "personal", label: "Pessoal", icon: "user" },
  { id: "team", label: "Equipe", icon: "users" }
];

let activeHubTab = "task";
let rtSearch = "";
let rtCat = "";
let structuredSearch = "";

function getUi(ui) {
  return ui && typeof ui.toast === "function" ? ui : window.stageUi;
}

function ensureTemplatesList() {
  if (!Array.isArray(store.state.richTemplates)) {
    store.state.richTemplates = structuredClone(DEFAULT_RICH_TEMPLATES);
  }
  return store.state.richTemplates;
}

function ensureBundles() {
  if (!store.state.templates || typeof store.state.templates !== "object") {
    store.state.templates = structuredClone(DEFAULT_TEMPLATE_BUNDLES);
  }
  for (const key of Object.keys(DEFAULT_TEMPLATE_BUNDLES)) {
    if (!Array.isArray(store.state.templates[key])) store.state.templates[key] = [];
  }
  return store.state.templates;
}

function normalizeSlash(raw) {
  let s = String(raw || "").trim().toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9/_-]/g, "");
  if (!s) return "";
  if (!s.startsWith("/")) s = "/" + s;
  return s.replace(/^\/+/, "/");
}

// ==================== RICH TEXT TEMPLATE EDITOR ====================
export function openRichTemplateEditor(existing = null, ui = null, presetCategory = null, presetHtml = "") {
  ui = getUi(ui);
  const list = ensureTemplatesList();
  const isEdit = Boolean(existing);

  const form = {
    name: existing?.name || "",
    slash: existing?.slash || "",
    category: existing?.category || presetCategory || "Produção",
    html: existing?.html || presetHtml || ""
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
        if (store.state.activeModule === "templates" && lastHubRoot) {
          renderRichTemplates(lastHubRoot.root, lastHubRoot.ui);
        }
      };
    }
  });
}

// ==================== STRUCTURED TEMPLATE EDITOR ====================
const KIND_FIELDS = {
  task: [
    { key: "title", label: "Título da tarefa", type: "text", required: true },
    { key: "priority", label: "Prioridade", type: "select", options: ["Baixa", "Média", "Alta", "Crítica"], default: "Média" },
    { key: "phase", label: "Fase do projeto", type: "text", default: "" },
    { key: "tags", label: "Tags (separadas por vírgula)", type: "text", default: "" },
    { key: "desc", label: "Descrição / checklist", type: "textarea", default: "" }
  ],
  finance: [
    { key: "title", label: "Descrição do lançamento", type: "text", required: true },
    { key: "type", label: "Tipo", type: "select", options: ["receita", "despesa"], default: "despesa" },
    { key: "category", label: "Categoria", type: "text", default: "Produção" },
    { key: "amount", label: "Valor (R$)", type: "number", default: "" },
    { key: "phase", label: "Fase", type: "text", default: "" }
  ],
  calendar: [
    { key: "title", label: "Título do evento", type: "text", required: true },
    { key: "type", label: "Tipo", type: "select", options: ["Show", "Ensaio", "Reunião", "Deadline", "Viagem", "Outro"], default: "Reunião" },
    { key: "time", label: "Horário", type: "text", default: "09:00" },
    { key: "phase", label: "Fase", type: "text", default: "" },
    { key: "notes", label: "Observações", type: "textarea", default: "" }
  ],
  tagset: [
    { key: "tags", label: "Tags (separadas por vírgula)", type: "text", required: true },
    { key: "description", label: "Para que serve este conjunto", type: "text", default: "" }
  ]
};

function openStructuredTemplateModal(kind, existing = null, ui = null) {
  ui = getUi(ui);
  const bundles = ensureBundles();
  const fields = KIND_FIELDS[kind] || [];
  const isEdit = Boolean(existing);
  const payload = { ...(existing?.payload || {}) };

  ui.openModal(isEdit ? "Editar Template" : `Novo Template de ${HUB_TABS.find(t => t.id === kind)?.label || kind}`, `
    <div class="field"><label>Nome do template *</label>
      <input type="text" id="stName" value="${esc(existing?.name || "")}" placeholder="Ex: Checklist de Montagem">
    </div>
    ${fields.map(f => {
      if (f.type === "select") {
        return `<div class="field"><label>${esc(f.label)}</label><select id="st_${f.key}">
          ${f.options.map(o => `<option value="${esc(o)}" ${(payload[f.key] ?? f.default) === o ? "selected" : ""}>${esc(o)}</option>`).join("")}
        </select></div>`;
      }
      if (f.type === "textarea") {
        return `<div class="field"><label>${esc(f.label)}</label><textarea id="st_${f.key}" rows="3">${esc(payload[f.key] ?? f.default ?? "")}</textarea></div>`;
      }
      return `<div class="field"><label>${esc(f.label)}</label><input type="${f.type}" id="st_${f.key}" value="${esc(payload[f.key] ?? f.default ?? "")}"></div>`;
    }).join("")}
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
      <button type="button" class="btn btn-ghost" id="stCancel">Cancelar</button>
      <button type="button" class="btn btn-neon" id="stSave">${svgIcon("save", 13)} Salvar template</button>
    </div>
  `, (body) => {
    body.querySelector("#stCancel").onclick = () => ui.closeModal();
    body.querySelector("#stSave").onclick = () => {
      const name = body.querySelector("#stName").value.trim();
      if (!name) return ui.toast("Informe o nome do template.");
      fields.forEach(f => {
        const el = body.querySelector(`#st_${f.key}`);
        if (el) payload[f.key] = el.value;
      });
      if (isEdit) {
        existing.name = name;
        existing.payload = payload;
        existing.updatedAt = Date.now();
      } else {
        bundles[kind].unshift({ id: uid("tpl-"), name, payload, updatedAt: Date.now() });
      }
      store.save(true);
      ui.closeModal();
      ui.toast(isEdit ? "Template atualizado!" : "Template criado!");
      if (store.state.activeModule === "templates" && lastHubRoot) {
        renderRichTemplates(lastHubRoot.root, lastHubRoot.ui);
      }
    };
  });
}

// ==================== APPLY TEMPLATES ====================
function applyStructuredTemplate(kind, tpl, ui) {
  const proj = store.getActiveProject();
  if (!proj || !tpl) return;
  const payload = tpl.payload || {};
  const today = todayLocalYMD();

  if (kind === "task") {
    proj.tasks = proj.tasks || [];
    const task = {
      id: "T" + Date.now().toString(36),
      title: payload.title || tpl.name,
      desc: payload.desc || "",
      status: "todo",
      priority: payload.priority || "Média",
      phase: payload.phase || (proj.phases?.[0]?.name || ""),
      tags: String(payload.tags || "").split(",").map(s => s.trim()).filter(Boolean),
      owners: [store.session.name],
      done: false,
      createdAt: Date.now(),
      columnHistory: [{ col: "todo", at: Date.now() }],
      timeSpentSec: 0,
      checklist: String(payload.desc || "").includes("[ ]")
        ? String(payload.desc).split("\n").filter(l => /\[[ x]\]/i.test(l)).map((l, i) => ({ id: `ci-${Date.now()}-${i}`, text: l.replace(/\[[ x]\]/i, "").trim(), done: /\[x\]/i.test(l) }))
        : []
    };
    proj.tasks.unshift(task);
    store.save(true);
    ui?.toast?.(`Tarefa "${task.title}" criada do template.`);
    if (typeof window.navigateTo === "function") window.navigateTo("tasks", `task-${task.id}`);
    return;
  }

  if (kind === "finance") {
    proj.finance = proj.finance || { ledger: [], workbooks: [] };
    const entry = {
      id: "F" + Date.now().toString(36),
      desc: payload.title || tpl.name,
      type: payload.type === "receita" ? "receita" : "despesa",
      category: payload.category || "Produção",
      amount: Number(String(payload.amount || "0").replace(",", ".")) || 0,
      phase: payload.phase || "",
      date: today,
      status: "previsto"
    };
    proj.finance.ledger = proj.finance.ledger || [];
    proj.finance.ledger.unshift(entry);
    const wb = (proj.finance.workbooks || []).find(w => w.id === proj.finance.activeWorkbookId) || proj.finance.workbooks?.[0];
    const sh = wb?.sheets?.find(s => s.id === proj.finance.activeSheetId) || wb?.sheets?.[0];
    if (sh) {
      sh.rows = sh.rows || [];
      sh.rows.unshift(entry);
    }
    store.save(true);
    ui?.toast?.(`Lançamento de ${fmtBRL(entry.amount)} criado.`);
    if (typeof window.navigateTo === "function") window.navigateTo("finance");
    return;
  }

  if (kind === "calendar") {
    proj.calendar = proj.calendar || [];
    const ev = {
      id: "EV" + Date.now().toString(36),
      title: payload.title || tpl.name,
      date: today,
      time: payload.time || "09:00",
      type: payload.type || "Reunião",
      phase: payload.phase || "",
      notes: payload.notes || "",
      createdAt: Date.now()
    };
    proj.calendar.push(ev);
    store.save(true);
    ui?.toast?.(`Evento "${ev.title}" criado para hoje.`);
    if (typeof window.navigateTo === "function") window.navigateTo("calendar");
    return;
  }

  if (kind === "tagset") {
    proj.customTags = proj.customTags || [];
    const palette = ["#00f0b5", "#38bdf8", "#a855f7", "#f59e0b", "#ff2a85", "#22c55e"];
    let added = 0;
    String(payload.tags || "").split(",").map(s => s.trim()).filter(Boolean).forEach((tag, idx) => {
      if (proj.customTags.some(t => String(t.label || t.name || t).toLowerCase() === tag.toLowerCase())) return;
      proj.customTags.push({
        id: "tag-" + Date.now().toString(36) + "-" + idx,
        label: tag,
        color: palette[idx % palette.length]
      });
      added++;
    });
    store.save(true);
    ui?.toast?.(`${added} tag(s) adicionada(s).`);
    if (typeof window.navigateTo === "function") window.navigateTo("tags");
  }
}

// ==================== HUB UI ====================
let lastHubRoot = null;

function renderStructuredTab(root, kind, ui) {
  const bundles = ensureBundles();
  const list = bundles[kind] || [];
  const q = structuredSearch.trim().toLowerCase();
  const filtered = q ? list.filter(t => `${t.name} ${JSON.stringify(t.payload || {})}`.toLowerCase().includes(q)) : list;
  const kindLabel = HUB_TABS.find(t => t.id === kind)?.label || kind;

  root.innerHTML = `
    <div class="toolbar" style="flex-wrap:wrap;gap:8px;">
      <div class="toolbar-group" style="flex:1 1 240px;">
        <input type="text" id="stSearch" value="${esc(structuredSearch)}" placeholder="Buscar template de ${esc(kindLabel.toLowerCase())}...">
      </div>
      <div class="toolbar-group">
        <button type="button" class="btn btn-sm btn-neon" id="stNew">${svgIcon("plus", 13)} Novo template</button>
      </div>
    </div>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:10px;">
      ${filtered.length ? filtered.map(t => `
        <div class="card card-3d" style="margin-bottom:0;display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">
            <strong style="font-size:14px;">${esc(t.name)}</strong>
            <span class="mono" style="font-size:10px;color:var(--muted);">${esc(kindLabel)}</span>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:5px;">
            ${Object.entries(t.payload || {}).filter(([, v]) => String(v || "").trim()).slice(0, 4).map(([k, v]) =>
              `<span class="chip" style="font-size:10.5px;">${esc(String(v).slice(0, 32))}</span>`
            ).join("")}
          </div>
          <div style="display:flex;gap:5px;margin-top:auto;">
            <button type="button" class="btn btn-sm btn-neon" data-st-apply="${esc(t.id)}">${svgIcon("zap", 12)} Usar</button>
            <button type="button" class="btn btn-sm" data-st-edit="${esc(t.id)}">${svgIcon("edit", 12)}</button>
            <button type="button" class="btn btn-sm btn-danger" data-st-del="${esc(t.id)}">${svgIcon("trash", 12)}</button>
          </div>
        </div>
      `).join("") : `<div class="card" style="color:var(--muted);grid-column:1/-1;">Nenhum template de ${esc(kindLabel.toLowerCase())}. Crie o primeiro.</div>`}
    </div>
  `;

  root.querySelector("#stSearch").oninput = (e) => {
    structuredSearch = e.target.value;
    renderStructuredTab(root, kind, ui);
  };
  root.querySelector("#stNew").onclick = () => openStructuredTemplateModal(kind, null, ui);
  root.querySelectorAll("[data-st-apply]").forEach(btn => {
    btn.onclick = () => {
      const tpl = list.find(t => t.id === btn.dataset.stApply);
      if (tpl) applyStructuredTemplate(kind, tpl, ui);
    };
  });
  root.querySelectorAll("[data-st-edit]").forEach(btn => {
    btn.onclick = () => {
      const tpl = list.find(t => t.id === btn.dataset.stEdit);
      if (tpl) openStructuredTemplateModal(kind, tpl, ui);
    };
  });
  root.querySelectorAll("[data-st-del]").forEach(btn => {
    btn.onclick = () => {
      const tpl = list.find(t => t.id === btn.dataset.stDel);
      if (!tpl) return;
      ui.confirmModal("Excluir template?", `Remover "${tpl.name}"?`, () => {
        bundles[kind] = (bundles[kind] || []).filter(x => x.id !== tpl.id);
        store.save(true);
        ui.toast("Template removido.");
        renderStructuredTab(root, kind, ui);
      });
    };
  });
}

function renderTextTab(root, ui, categoryFilter = "") {
  const all = ensureTemplatesList();
  const templates = categoryFilter ? all.filter(t => (t.category || "") === categoryFilter) : all;
  const categories = [...new Set([...DEFAULT_TPL_CATEGORIES, ...all.map(t => t.category).filter(Boolean)])];

  root.innerHTML = `
    <div class="info-banner" style="margin-bottom:12px;font-size:12.5px;">
      ${svgIcon("templates", 14)} <strong>Templates Rich Text com atalho <span class="mono">/comando</span>:</strong>
      digite <span class="mono">/</span> em qualquer editor para inserir. Variáveis: <span class="mono">{{projeto}}</span>, <span class="mono">{{data}}</span>, <span class="mono">{{cidade}}</span>, <span class="mono">{{usuario}}</span>, <span class="mono">{{hoje}}</span>.
    </div>
    <div class="toolbar" style="flex-wrap:wrap;gap:8px;">
      <div class="toolbar-group" style="flex:1 1 260px;">
        <input type="text" id="rtplSearch" value="${esc(rtSearch)}" placeholder="Buscar por nome, /comando ou conteúdo...">
        ${categoryFilter ? "" : `
          <select id="rtplCatFilter" style="width:auto;min-width:150px;">
            <option value="">Todas Categorias</option>
            ${categories.map(c => `<option value="${esc(c)}" ${rtCat === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
          </select>
        `}
      </div>
      <div class="toolbar-group">
        <button type="button" class="btn btn-sm" id="btnImportTpls">${svgIcon("upload", 13)} Importar</button>
        <button type="button" class="btn btn-sm" id="btnExportTpls">${svgIcon("download", 13)} Exportar</button>
        <button type="button" class="btn btn-sm btn-neon" id="btnNewRichTpl">${svgIcon("plus", 13)} Novo template</button>
      </div>
    </div>
    <div id="rtplGridHost"></div>
  `;

  const renderCards = () => {
    const q = rtSearch.trim().toLowerCase();
    const filtered = templates.filter(t => {
      if (!categoryFilter && rtCat && (t.category || "") !== rtCat) return false;
      if (q) {
        const hay = `${t.name} ${t.slash} ${t.category || ""} ${t.html || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const host = root.querySelector("#rtplGridHost");
    if (!filtered.length) {
      host.innerHTML = `<div class="card" style="text-align:center;padding:28px;color:var(--muted);">Nenhum template encontrado. Clique em "+ Novo template".</div>`;
      return;
    }

    host.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:10px;">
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
              <button type="button" class="btn btn-sm btn-ghost" data-rtpl-copy="${esc(t.id)}" title="Copiar atalho /comando">${svgIcon("copy", 13)} Copiar</button>
              <div style="display:flex;gap:5px;">
                <button type="button" class="btn btn-sm" data-rtpl-edit="${esc(t.id)}" title="Editar template">${svgIcon("edit", 13)}</button>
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
        const t = all.find(x => x.id === btn.dataset.rtplCopy);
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
        const t = all.find(x => x.id === btn.dataset.rtplEdit);
        if (t) openRichTemplateEditor(t, ui);
      };
    });
    host.querySelectorAll("[data-rtpl-dup]").forEach(btn => {
      btn.onclick = () => {
        const t = all.find(x => x.id === btn.dataset.rtplDup);
        if (!t) return;
        let slash = `${t.slash}-copia`;
        let n = 2;
        while (all.some(x => x.slash === slash)) slash = `${t.slash}-copia-${n++}`;
        all.unshift({
          ...structuredClone(t),
          id: uid("rtpl-"),
          name: `${t.name} (Cópia)`,
          slash,
          updatedAt: todayLocalYMD()
        });
        store.save(true);
        ui.toast(`Template duplicado como ${slash}!`);
        renderCards();
      };
    });
    host.querySelectorAll("[data-rtpl-del]").forEach(btn => {
      btn.onclick = () => {
        const t = all.find(x => x.id === btn.dataset.rtplDel);
        if (!t) return;
        ui.confirmModal("Mover Template para Lixeira?", `Enviar "${t.name}" (${t.slash}) para a lixeira (30 dias)?`, () => {
          store.pushUndoSnapshot(`Excluir template ${t.name}`);
          store.moveToTrash("rich-template", t, t.name);
          store.state.richTemplates = all.filter(x => x.id !== t.id);
          store.save(true);
          if (typeof ui.toastUndo === "function") ui.toastUndo(`Template "${t.name}" movido para a lixeira.`);
          else ui.toast(`Template "${t.name}" movido para a lixeira.`);
          renderCards();
        });
      };
    });
  };

  root.querySelector("#rtplSearch").oninput = (e) => { rtSearch = e.target.value; renderCards(); };
  root.querySelector("#rtplCatFilter")?.addEventListener("change", (e) => { rtCat = e.target.value; renderCards(); });
  root.querySelector("#btnNewRichTpl").onclick = () => openRichTemplateEditor(null, ui, categoryFilter || null);

  root.querySelector("#btnExportTpls").onclick = () => {
    const data = { version: 1, richTemplates: all, templates: ensureBundles() };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `stageos_templates_${todayLocalYMD()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    ui.toast("Templates exportados!");
  };

  root.querySelector("#btnImportTpls").onclick = () => {
    const inp = document.createElement("input");
    inp.type = "file";
    inp.accept = ".json";
    inp.onchange = async () => {
      const f = inp.files?.[0];
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        let addedRich = 0;
        let addedStructured = 0;
        const incomingRich = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.richTemplates) ? parsed.richTemplates : (Array.isArray(parsed?.templates) ? parsed.templates : []));
        for (const item of incomingRich) {
          if (!item?.name) continue;
          const slash = normalizeSlash(item.slash || item.name);
          if (!slash || all.some(t => String(t.slash || "").toLowerCase() === slash.toLowerCase())) continue;
          all.push({
            id: uid("rtpl-"),
            name: String(item.name).trim(),
            slash,
            category: String(item.category || categoryFilter || "Geral").trim(),
            html: String(item.html || ""),
            updatedAt: todayLocalYMD()
          });
          addedRich++;
        }
        if (parsed?.templates && !Array.isArray(parsed.templates) && typeof parsed.templates === "object") {
          const bundles = ensureBundles();
          for (const [kind, list] of Object.entries(parsed.templates)) {
            if (!Array.isArray(list) || !Array.isArray(bundles[kind])) continue;
            list.forEach(item => {
              if (!item?.name) return;
              bundles[kind].push({ id: uid("tpl-"), name: String(item.name), payload: item.payload || {}, updatedAt: Date.now() });
              addedStructured++;
            });
          }
        }
        store.save(true);
        ui.toast(`${addedRich} texto + ${addedStructured} estruturado(s) importado(s).`);
        renderCards();
      } catch (err) {
        ui.toast(`Erro ao ler JSON: ${err?.message || "arquivo inválido"}`);
      }
    };
    inp.click();
  };

  renderCards();
}

export function renderRichTemplates(root, ui) {
  ui = getUi(ui);
  lastHubRoot = { root, ui };
  const bundles = ensureBundles();
  const counts = {
    task: (bundles.task || []).length,
    finance: (bundles.finance || []).length,
    calendar: (bundles.calendar || []).length,
    text: ensureTemplatesList().length,
    tagset: (bundles.tagset || []).length,
    personal: ensureTemplatesList().filter(t => t.category === "Pessoal").length,
    team: ensureTemplatesList().filter(t => t.category === "Equipe").length
  };

  root.innerHTML = `
    <div class="seg-control" style="flex-wrap:wrap;gap:4px;margin-bottom:12px;">
      ${HUB_TABS.map(t => `
        <button type="button" class="seg-btn ${activeHubTab === t.id ? "active" : ""}" data-hub-tab="${t.id}" style="display:inline-flex;align-items:center;gap:5px;">
          ${svgIcon(t.icon, 13)} ${esc(t.label)}
          <span class="mono" style="font-size:10px;opacity:0.7;">${counts[t.id] ?? 0}</span>
        </button>
      `).join("")}
    </div>
    <div id="hubBody"></div>
  `;

  root.querySelectorAll("[data-hub-tab]").forEach(btn => {
    btn.onclick = () => {
      activeHubTab = btn.dataset.hubTab;
      rtSearch = "";
      structuredSearch = "";
      renderRichTemplates(root, ui);
    };
  });

  const body = root.querySelector("#hubBody");
  if (["task", "finance", "calendar", "tagset"].includes(activeHubTab)) {
    renderStructuredTab(body, activeHubTab, ui);
  } else if (activeHubTab === "personal") {
    renderTextTab(body, ui, "Pessoal");
  } else if (activeHubTab === "team") {
    renderTextTab(body, ui, "Equipe");
  } else {
    renderTextTab(body, ui, "");
  }

  // "Salvar como template" a partir do menu de contexto
  try {
    const raw = sessionStorage.getItem("stageos_tpl_prefill");
    if (raw && activeHubTab === "text") {
      sessionStorage.removeItem("stageos_tpl_prefill");
      const prefill = JSON.parse(raw);
      if (prefill?.text && Date.now() - Number(prefill.at || 0) < 120000) {
        setTimeout(() => {
          openRichTemplateEditor(null, ui, "Geral", prefill.html || "");
        }, 160);
      }
    }
  } catch (_) {}
}

export { openStructuredTemplateModal };
