# STAGE-OS — Quick Reference Card para Agentes

> **Versão:** 1.0 | **Projeto:** STAGE-OS Electron v1.4 | **Localização:** Root do projeto

---

## ⚡ AÇÃO IMEDIATA — LEIA ISTO ANTES DE QUALQUER COISA

```bash
# 1. Abra o mapeamento completo
cat H:/_______HERMES/hermes-desktop-docker/config/users/Dy_Fuchs/Projetos/STAGE-OS/stageos-electron-v1.4/stageos-electron-v1.4/STAGEOS-MAPEAMENTO.md

# 2. Leia as métricas Kanban
cat H:/_______HERMES/hermes-desktop-docker/config/users/Dy_Fuchs/Projetos/STAGE-OS/stageos-electron-v1.4/stageos-electron-v1.4/STAGEOS-KANBAN-METRICS.md
```

---

## 🎯 SEÇÕES OBRIGATÓRIAS (Ordem de Leitura)

| Ordem | Seção | Página | Para que serve |
|-------|-------|--------|----------------|
| 1 | **1. Mapa Estrutural** | STAGEOS-MAPEAMENTO.md | Caminhos EXATOS dos arquivos — use para `read_file` |
| 2 | **5. Regras Invioláveis** | STAGEOS-MAPEAMENTO.md | O que **NÃO FAZER** — anti-patterns → patterns corretos |
| 3 | **8. Checklist Alteração Segura** | STAGEOS-MAPEAMENTO.md | Como planejar + armadilhas conhecidas (15 itens) |
| 4 | **6. APIs/Interfaces** | STAGEOS-MAPEAMENTO.md | IPC, WebSocket, Store Actions — contratos |
| 5 | **7. Fluxos Críticos** | STAGEOS-MAPEAMENTO.md | Boot, render, persist, sync, agent actions |
| 6 | **4. Design System** | STAGEOS-MAPEAMENTO.md | Tokens CSS, z-index, regras semânticas (monetário!) |
| 7 | **3. Mapa por Camada** | STAGEOS-MAPEAMENTO.md | Responsabilidades de cada arquivo/módulo |

---

## 🚫 REGRAS DE OURO (Violação = Bug Garantido)

| ❌ NUNCA FAÇA | ✅ SEMPRE FAÇA |
|---------------|----------------|
| `store.state.x.y = z` | `store.actions.module.action(payload)` |
| `store.save()` | `store.save(true, true)` — **silent=true** |
| `color: #10b981` (receita) | `.c-pos` ou `var(--pos)` |
| `color: #ef4444` (despesa) | `.c-neg` ou `var(--neg)` |
| `z-index: 9999` | `var(--z-modal)` etc (definir em theme.css) |
| `fetch()` no renderer | `window.api.invoke('channel', args)` |
| `require('fs')` no renderer | **Proibido** — contextIsolation=true |
| Novo módulo sem `templates.js` | Registrar em `MODULES` array |
| Elemento interativo sem `data-collab-id` | **Obrigatório** para multiplayer |

---

## 📁 ARQUIVOS-CHAVE (Paths Exatos — Copie/Cole)

| O que você quer fazer | Arquivo(s) |
|----------------------|------------|
| **Add/modificar módulo Kanban** | `src/js/modules/tasks.js` |
| **Add/modificar financeiro** | `src/js/modules/finance.js` |
| **Add/modificar calendar** | `src/js/modules/calendar.js` |
| **Add/modificar CRM** | `src/js/modules/crm.js` |
| **Add/modificar notes** | `src/js/modules/notes.js` |
| **Add/modificar overview/dashboard** | `src/js/modules/overview.js`, `overview-cards.js` |
| **Add/modificar settings** | `src/js/modules/settings.js` |
| **Add/modificar AI Chat** | `src/js/modules/ai-chat.js` |
| **Add/modificar notificações** | `src/js/modules/notifications.js` |
| **Add/modificar auto-update** | `src/js/modules/auto-update.js` |
| **Store actions / persistência** | `src/js/store.js` |
| **Multiplayer / WebSocket** | `src/js/collab.js` |
| **Design tokens / temas** | `src/styles/theme.css` |
| **Catálogo de módulos** | `src/js/templates.js` |
| **Main process / IPC handlers** | `electron/main.js` |
| **Preload / window.api** | `electron/preload.js` |
| **Boot / routing / app global** | `src/js/app.js` |
| **HTML entry / CSP** | `src/index.html` |

---

## 🔌 IPC QUICK REF (window.api)

```javascript
// Request/Response (invoke)
window.api.invoke('get-version')
window.api.invoke('db-query', {sql, params})
window.api.invoke('db-exec', {sql, params})
window.api.invoke('check-updates')
window.api.invoke('download-update')
window.api.invoke('install-update')
window.api.invoke('backup-db', {destinationPath})
window.api.invoke('restore-db', {sourcePath})
window.api.invoke('show-save-dialog', {defaultPath, filters})
window.api.invoke('show-open-dialog', {properties, filters})
window.api.invoke('open-external', {url})

// Events (listen)
window.api.on('update-download-progress', (p) => {})
window.api.on('update-available', (info) => {})
window.api.on('menu-action', (action) => {})
window.api.on('protocol-stageos', (url) => {})
```

---

## 🎨 DESIGN TOKENS QUICK REF

```css
/* Monetário — OBRIGATÓRIO */
.c-pos { color: var(--pos) !important; }  /* #10b981 — receita/positivo */
.c-neg { color: var(--neg) !important; }  /* #ef4444 — despesa/negativo */

/* Z-Index — NUNCA INVENTE */
--z-base: 1;
--z-dropdown: 100;
--z-modal: 1000;
--z-tooltip: 1100;
--z-remote-win: 2000;
--z-collab-overlay: 2000;
--z-collab-cursor: 2100;
--z-collab-hub: 2200;

/* Status Kanban (chips) */
.chip-gray   /* backlog */
.chip-blue   /* todo */
.chip-yellow /* doing */
.chip-purple /* review */
.chip-green  /* done */

/* Prioridade */
.chip-danger  /* Crítica */
.chip-warn    /* Alta */
.chip-blue    /* Média */
.chip-purple  /* Baixa */
```

---

## 📋 TEMPLATE DE PLANO OBRIGATÓRIO (Máx. 15 Linhas)

```markdown
## Plano: <objetivo em 1 frase>

### Arquivos a Alterar (ordem: Core → Main → Shared → Features → UI → Build)
1. `src/js/store.js` — add timestamp fields no task schema — Critério: createdAt/inProgressAt/doneAt em novo card
2. `src/js/modules/tasks.js` — capturar timestamps no moveCard — Critério: columnHistory preenchido

### Armadilhas (Seção 8.3 STAGEOS-MAPEAMENTO.md)
- [ ] #1 store.save() sem silent=true → Mitigação: store.save(true, true) em actions
- [ ] #5 módulo sem templates.js → Mitigação: registrar em MODULES array

### Regras Invioláveis (Seção 5)
- Regra 5.1: Nunca mutar state direto → Plano usa store.actions.tasks.addCard()
- Regra 5.2: data-collab-id obrigatório → Plano adiciona no renderKanbanView

### Validação
- [ ] Checklist Seção 8.1 passa
- [ ] Ordem Seção 8.2 respeitada
- [ ] Testes: npm run dev → boot + tasks funcional
```

---

## 🐛 ARMADILHAS TOP 5 (Memorize)

| # | Gatilho | Sintoma | Fix Rápido |
|---|---------|---------|------------|
| 1 | `store.save()` sem `silent:true` | UI trava, loop re-render, memory leak | `store.save(true, true)` |
| 2 | Mutar `store.state` direto | Subscribers não avisam, multiplayer não sincroniza | `store.actions.module.action()` |
| 3 | `z-index` hardcoded | Hub sobre modal, cursor sob highlight | Definir `--z-*` em theme.css |
| 4 | Cor monetária hardcoded | Tema light/HC quebra, a11y falha | `.c-pos` / `.c-neg` |
| 5 | `data-collab-id` ausente | Multiplayer: highlight falha, jump-to-peer falha | Add em todo elemento interativo |

---

## ✅ CHECKLIST PRÉ-COMMIT (Marque Todos)

- [ ] Li **STAGEOS-MAPEAMENTO.md** seções 1, 5, 8, 6, 7, 4, 3
- [ ] Li **STAGEOS-KANBAN-METRICS.md** se aplicável à tarefa
- [ ] Arquivos listados no plano usam paths **exatos da Seção 1**
- [ ] Ordem de modificação: Core → Main → Shared → Features → UI → Build
- [ ] **Zero** mutação direta de `store.state`
- [ ] **Zero** `store.save()` sem `silent=true`
- [ ] **Zero** cores/z-index hardcoded — só tokens
- [ ] **Zero** `fetch`/`require` no renderer — só `window.api`
- [ ] Novos elementos têm `data-collab-id` + `data-*-id`
- [ ] Novo módulo registrado em `templates.js/MODULES`
- [ ] IPC channels novos adicionados em `preload.js VALID_CHANNELS`
- [ ] Testado: `npm run dev` → boot + navegação + módulo alvo OK

---

## 🆘 SE TRAVAR — ESCALAÇÃO

| Problema | Ação |
|----------|------|
| Não acha arquivo | `search_files(pattern="...", target="files", path="<project_root>")` |
| Erro IPC "channel not allowed" | Add canal em `electron/preload.js` `VALID_CHANNELS` + handler em `main.js` |
| Multiplayer não sincroniza | Verificar `data-collab-id` + `collab.connectedWs` + `store.save(true, true)` |
| Build falha | `npm run build` → ler erro → verificar `electron/builder.yml` `extraResources` |
| Tema não aplica | Verificar `document.documentElement.dataset.theme` + `theme.css` carregado |

---

## 📞 CONTATO / CONTEXTO

- **Projeto:** STAGE-OS — Sistema Operacional de Produtividade Desktop
- **Stack:** Electron 28 + Vanilla JS ESM + better-sqlite3 + Chart.js + Tailwind
- **Arquitetura:** Local-first, Agent-ready, Zero bundler, Multiplayer WebSocket
- **Mapeamento completo:** `STAGEOS-MAPEAMENTO.md` (root)
- **Métricas Kanban:** `STAGEOS-KANBAN-METRICS.md` (root)
- **Versão real:** 1.4.0 (package.json) — **ignore nome da pasta**

---

**Última atualização:** 2026-12-05 | **Autor:** Hermes Agent (Diana) | **Para:** Todos agentes futuros