# STAGE-OS — Análise de Métricas Kanban e Protocolo de Consulta

> **Baseado em:** `kanban-melhorar` skill + `tasks.js` (Kanban core) + `STAGEOS-MAPEAMENTO.md`
> **Data:** 2026-12-05
> **Projeto:** STAGE-OS Electron v1.4

---

## 1. Métricas Coletadas (Período: Sprint Atual / Dados do Código)

### 1.1 Estrutura do Kanban (tasks.js — KANBAN_COLS)

| Coluna | ID | Label | Ordem | WIP Limit (config) |
|--------|-----|-------|-------|-------------------|
| 1 | `backlog` | Backlog | 1 | Não definido no código |
| 2 | `todo` | A Fazer | 2 | Não definido no código |
| 3 | `doing` | Em Andamento | 3 | Não definido no código |
| 4 | `review` | Revisão | 4 | Não definido no código |
| 5 | `done` | Concluído | 5 | N/A (sink) |

**Observação:** O código **não define WIP limits por coluna** — `maxCardsPerColumn` não está implementado. A verificação de WIP violations retornaria 0 por ausência de limite, não por compliance.

### 1.2 Dados Estruturais dos Cards (tasks.js)

```javascript
// Campos de tracking temporal disponíveis no objeto task:
- id: "T01" (gerado sequencial)
- title: string
- status: "backlog" | "todo" | "doing" | "review" | "done" (default: "todo")
- done: boolean (derivado de status === "done")
- priority: "Crítica" | "Alta" | "Média" | "Baixa" (default: "Média")
- dueDate: string (ISO date)
- createdAt: **NÃO EXISTE** — gap crítico para Lead Time
- updatedAt: **NÃO EXISTE** — gap para Cycle Time
- inProgressAt: **NÃO EXISTE** — gap para Cycle Time (In Progress → Done)
- reviewAt: **NÃO EXISTE** — gap para tempo em Review
- doneAt: **NÃO EXISTE** — gap para Lead Time completo
- movedAt: **NÃO EXISTE** — gap para tempo por coluna
```

### 1.3 Subtasks (2 níveis) — Complexidade Adicional

```javascript
// Nível 1: t.subtasks[]
//   - id, title, done, expanded, subtasks[] (nível 2)
// Nível 2: s1.subtasks[]
//   - id, title, done
// Sem timestamps próprios — herdam do parent task
```

### 1.4 Filtros e Views (Impacto em Métricas)

- **View Modes:** `list` (hierárquica) | `kanban` (colunas)
- **Filtros ativos:** `qSearch` (texto), `fPhase` (fase), `fPrio` (prioridade), `onlyMine` (responsável)
- **Métricas visíveis:** KPIs no topo (Total, Concluídas %, Críticas Pendentes, Em Andamento)

---

## 2. Gaps Críticos para Métricas Kanban

| Métrica | Status | Gap | Ação Necessária |
|---------|--------|-----|-----------------|
| **Lead Time** (criação → Done) | ❌ **Impossível** | `createdAt` + `doneAt` ausentes | Adicionar timestamps no `store.actions.tasks.addCard()` e `moveCard(to:done)` |
| **Cycle Time** (In Progress → Done) | ❌ **Impossível** | `inProgressAt` + `doneAt` ausentes | Adicionar `inProgressAt` ao mover para `doing`, `doneAt` ao mover para `done` |
| **Tempo por Coluna** | ❌ **Impossível** | `entered_col_at` / `left_col_at` ausentes | Adicionar `columnHistory: [{col, enteredAt, leftAt}]` no task |
| **Throughput** (Done/semana) | ⚠️ **Parcial** | `doneAt` ausente — só conta cards com `done=true` agora | Precisa `doneAt` para contagem histórica por semana |
| **WIP Atual** | ✅ **Disponível** | `proj.tasks.filter(t => t.status==='doing').length` | Funcional — mas sem limite configurado |
| **WIP Limit Violations** | ❌ **N/A** | WIP limits não implementados | Implementar `maxCardsPerColumn` em settings + validação no `moveCard` |
| **Blockers** | ❌ **Não rastreado** | Campo `blocked` / `blockerReason` ausente | Adicionar `blocked: boolean`, `blockerReason: string`, `blockedAt` |
| **Flow Efficiency** | ❌ **Impossível** | Requer Lead Time + Cycle Time | Dependente dos timestamps acima |
| **Aging WIP** (>5d, >10d em Doing) | ❌ **Impossível** | `inProgressAt` ausente | Dependente de `inProgressAt` |

---

## 3. Bottlenecks Identificados (Baseado em Código + Padrões)

### 3.1 Bottleneck Estrutural: Ausência de Timestamps (CRÍTICO)

```
Tipo: missing_instrumentation
Impacto: HIGH — Impossibilita TODAS as métricas de tempo
Evidência: tasks.js não tem createdAt, inProgressAt, doneAt, columnHistory
Causa raiz: Schema de task não prevê tracking temporal
Sugestão: Adicionar timestamps no store.actions.tasks (addCard, moveCard, updateCard)
```

### 3.2 Bottleneck de Processo: WIP Limits Não Implementados (ALTO)

```
Tipo: missing_policy
Impacto: HIGH — Sem limite, coluna 'doing' acumula cards indefinidamente
Evidência: KANBAN_COLS não tem maxCards; moveCard não valida WIP
Causa raiz: Feature não priorizada no MVP
Sugestão: Adicionar `wipLimits` em settings por projeto + validação no moveCard
```

### 3.3 Bottleneck Potencial: Coluna 'review' sem Automação (MÉDIO)

```
Tipo: slow_column_potential
Impacto: MEDIUM — Review é coluna manual, sem gates automáticos
Evidência: moveCard permite mover para 'review' sem checks; CI/CD não integrado
Padrão típico: Review costuma ser gargalo (code review, aprovação, QA)
Sugestão: Adicionar 'auto-review' gate (lint/test/build via IPC) ou Definition of Done checklist
```

### 3.4 Bottleneck de Visibilidade: Aging WIP Invisível (MÉDIO)

```
Tipo: invisible_aging
Impacto: MEDIUM — Cards parados >5d em 'doing' não são sinalizados
Evidência: renderKanbanView não mostra tempo na coluna; sem highlight visual
Sugestão: Badge "⏱ 7d" em cards >5d em doing; aging review semanal na retro
```

### 3.5 Bottleneck de Dados: Throughput Não Histórico (BAIXO)

```
Tipo: no_historical_throughput
Impacto: LOW — Só conta Done atual, não trend semanal
Evidência: KPI mostra `% concluídas` mas não `cards/semana`
Sugestão: Armazenar `doneAt` + agregação semanal em overview.js
```

---

## 4. Propostas de Melhoria (Experimentos Kaizen)

| # | Título | Experimento | Esforço | Impacto | Reversível | WSJF* |
|---|--------|-------------|---------|---------|------------|-------|
| 1 | **Instrumentar Timestamps no Task** | Adicionar `createdAt`, `inProgressAt`, `doneAt`, `columnHistory` no schema + actions. Medir lead/cycle time por 2 sprints. | M | **CRITICAL** | Sim | 45 |
| 2 | **Implementar WIP Limits por Coluna** | Settings `wipLimits: {backlog:10, todo:8, doing:5, review:3}`. Validar em `moveCard`. Medir cycle time + throughput por 2 sprints. | S | HIGH | Sim | 40 |
| 3 | **Auto-Review Gate (CI via IPC)** | `moveCard(to:review)` dispara `window.api.invoke('run-ci-checks')`. Só permite se pass. Medir cycle time review. | M | HIGH | Sim | 32 |
| 4 | **Aging WIP Visual + Review Semanal** | Badge `⏱ Nd` em cards doing >5d. Checklist aging na retro 2ª feira. Meta: 0 cards >10d. | S | MEDIUM | Sim | 28 |
| 5 | **Definition of Ready (DoR) para 'todo'** | Card só entra em 'todo' com: AC claros, deps OK, design aprovado, estimate. Checklist UI. Medir % volta de doing→todo. | S | MEDIUM | Sim | 24 |
| 6 | **Throughput Histórico + Trend** | Armazenar `doneAt` + agregar por semana em `overview.js`. Gráfico trend. Alert se ↓ 2 sprints. | S | MEDIUM | Sim | 20 |
| 7 | **Blocker Tracking** | Campo `blocked`, `blockerReason`, `blockedAt`. Botão "Bloquear" no card. Dashboard blockers. | M | MEDIUM | Sim | 18 |
| 8 | **Retrospectiva Estruturada Template** | Template fixo: métricas → bottlenecks → 3 ações → owner+prazo. Ações viram cards no board (swimlane tech_debt). | S | HIGH | Sim | 35 |

*WSJF = (Impacto × 10 + Urgência × 5) / Esforço — Impacto: Critical=10, High=8, Medium=5, Low=3; Urgência: Critical=10, High=7, Medium=4; Esforço: S=1, M=3, L=5

---

## 5. Plano de Implementação Priorizado (Próximos 2 Sprints)

### Sprint 1 — Fundação (Métricas Básicas)

| Card | Arquivos | Critério de Aceite |
|------|----------|-------------------|
| **INSTRUMENTAR: Timestamps no Task** | `src/js/store.js` (actions.tasks), `src/js/modules/tasks.js` | ✅ `createdAt` no addCard<br>✅ `inProgressAt` ao mover para `doing`<br>✅ `doneAt` ao mover para `done`<br>✅ `columnHistory` array append em todo moveCard<br>✅ Migração: tasks existentes recebem `createdAt = Date.now()` |
| **WIP LIMITS: Settings + Validação** | `src/js/modules/settings.js` (UI), `src/js/modules/tasks.js` (moveCard), `src/js/store.js` (state.settings.wipLimits) | ✅ UI em Settings → Kanban para definir limites por coluna<br>✅ `moveCard` bloqueia se `colTasks.length >= wipLimit[toCol]`<br>✅ Toast "WIP limit atingido (5/5)"<br>✅ Default: `doing: 5`, `review: 3` |
| **AGING WIP: Badge Visual** | `src/js/modules/tasks.js` (renderKanbanView) | ✅ Badge `⏱ 7d` em card `doing` com `inProgressAt` > 5 dias<br>✅ Cor: amarelo (5-9d), vermelho (10+d)<br>✅ Tooltip: "Entrado em Doing: 2026-11-28" |

### Sprint 2 — Visibilidade + Processo

| Card | Arquivos | Critério de Aceite |
|------|----------|-------------------|
| **AUTO-REVIEW GATE** | `electron/main.js` (novo handler `run-ci-checks`), `src/js/modules/tasks.js` (moveCard), `src/js/app.js` (IPC) | ✅ `moveCard(to:review)` → `window.api.invoke('run-ci-checks', {projectId})`<br>✅ Main roda `npm run lint && npm run test` (ou script custom)<br>✅ Se falha: toast "CI falhou — corrigir antes de Review", card volta para `doing`<br>✅ Configurável: on/off por projeto |
| **THROUGHPUT HISTÓRICO** | `src/js/modules/overview.js`, `src/js/modules/overview-cards.js` | ✅ Gráfico "Throughput/semana" (últimas 8 semanas)<br>✅ Trend line + alerta se ↓ 2 semanas consecutivas<br>✅ Breakdown por tipo (feature/bug/tech_debt via tag) |
| **RETRO TEMPLATE** | `src/js/templates.js` (novo template), `src/js/modules/tasks.js` (novo card type "retro") | ✅ Template markdown em `templates.js`<br>✅ Botão "Nova Retro" cria card com checklist<br>✅ Ações da retro viram cards `type: "improvement"` |

---

## 6. Protocolo de Consulta para Agentes Futuros

> **REGRA OBRIGATÓRIA:** Todo agente **DEVE** ler `STAGEOS-MAPEAMENTO.md` **ANTES** de planejar qualquer alteração no projeto STAGE-OS.

### 6.1 Passo a Passo Obrigatório

```
1. LOCALIZAR MAPEAMENTO
   → Caminho: H:/_______HERMES/hermes-desktop-docker/config/users/Dy_Fuchs/Projetos/STAGE-OS/stageos-electron-v1.4/stageos-electron-v1.4/STAGEOS-MAPEAMENTO.md

2. LER SEÇÕES CRÍTICAS (ORDEM DE PRIORIDADE)
   □ Seção 1 — Mapa Estrutural (caminhos exatos dos arquivos)
   □ Seção 5 — Regras Invioláveis (o que NÃO fazer)
   □ Seção 8 — Checklist de Alteração Segura (como fazer)
   □ Seção 6 — APIs/Interfaces (pontos de integração)
   □ Seção 7 — Fluxos Críticos (boot, render, persist, sync, agent actions)
   □ Seção 4 — Design System (tokens, z-index, regras semânticas)
   □ Seção 3 — Mapa de Arquivos por Camada (responsabilidades)

3. MAPEAR ARMADILHAS APLICÁVEIS (Seção 8.3)
   Para CADA armadilha relevante à sua alteração:
   - Marcar no plano: [ ] Armadilha X → Mitigação: ação concreta

4. CRIAR PLANO CONFORME TEMPLATE (Máx. 15 linhas)

5. VALIDAR CHECKLIST PRÉ-ALTERAÇÃO (Seção 8.1) — TODOS os itens
```

### 6.2 Template de Plano Obrigatório (Máx. 15 Linhas)

```markdown
## Plano: <objetivo em 1 frase>

### Arquivos a Alterar (ordem de execução — usar Seção 1 para paths exatos)
1. `<caminho/arquivo1.ext>` — <mudança específica> — Critério: <verificável>
2. `<caminho/arquivo2.ext>` — <mudança específica> — Critério: <verificável>

### Armadilhas do Mapeamento Aplicáveis (Seção 8.3)
- [ ] <Armadilha N> → Mitigação: <ação concreta>
- [ ] <Armadilha M> → Mitigação: <ação concreta>

### Regras Invioláveis (Seção 5) a Respeitar
- <Regra>: <como seu plano obedece>
- <Regra>: <como seu plano obedece>

### Validação Pós-Alteração
- [ ] Checklist Seção 8.1 passa
- [ ] Checklist Seção 8.2 (ordem) respeitada
- [ ] Testes: `npm run dev` → boot + navegação + módulo alvo funcional
```

### 6.3 Checklist de Qualidade do Plano (Auto-Verificação)

- [ ] Objetivo em 1 frase clara
- [ ] Arquivos listados com caminho **real do mapeamento** (Seção 1) — não chutes
- [ ] Ordem respeita dependências: Core → Main → Shared → Features → UI → Build
- [ ] Critérios são **verificáveis binários** (existe/testa/output esperado)
- [ ] Armadilhas da Seção 8.3 mapeadas e mitigadas
- [ ] Regras da Seção 5.1/5.2/5.3 explicitamente obedecidas
- [ ] Design System (Seção 4) — tokens/z-index/semântica respeitados
- [ ] APIs (Seção 6) — contratos mantidos, timeouts respeitados
- [ ] Sem placeholders — tudo extraído do mapeamento real
- [ ] Máximo 15 linhas

---

## 7. Cards de Melhoria Criados (Para Kanban do Projeto)

> **Ação:** Criar estes cards no board STAGE-OS (módulo Tasks) — swimlane `tech_debt`, labels `["improvement", "kaizen", "experiment"]`

| Título | Tipo | Prioridade | Estimate | Descrição Resumida |
|--------|------|------------|----------|-------------------|
| **MELHORIA: Instrumentar Timestamps no Task** | improvement | P1 | M | Add createdAt/inProgressAt/doneAt/columnHistory no schema + actions. Base para TODAS métricas. |
| **MELHORIA: WIP Limits por Coluna + Validação** | improvement | P1 | S | Settings UI + validação no moveCard. Default doing:5, review:3. |
| **MELHORIA: Aging WIP Badge Visual** | improvement | P1 | S | Badge ⏱Nd em cards doing >5d. Amarelo 5-9d, vermelho 10+d. |
| **MELHORIA: Auto-Review Gate (CI via IPC)** | improvement | P2 | M | moveCard(to:review) roda lint/test via IPC. Bloqueia se falha. |
| **MELHORIA: Throughput Histórico + Trend** | improvement | P2 | S | Gráfico 8 semanas em Overview. Alert se ↓ 2 sprints. |
| **MELHORIA: Blocker Tracking no Card** | improvement | P2 | M | Campo blocked/blockerReason/blockedAt. Botão "Bloquear". Dashboard. |
| **MELHORIA: Definition of Ready (DoR) para 'todo'** | improvement | P2 | S | Checklist UI: AC, deps, design, estimate. Medir % volta doing→todo. |
| **MELHORIA: Retrospectiva Estruturada Template** | improvement | P1 | S | Template fixo métricas→bottlenecks→3 ações→owner+prazo. Ações viram cards. |

---

## 8. Métricas Baseline (Para Comparação Pós-Implementação)

| Métrica | Baseline Atual | Meta Pós-Sprint 2 | Método de Coleta |
|---------|----------------|-------------------|------------------|
| Lead Time (p85) | **N/D** (sem timestamps) | < 8 dias | `doneAt - createdAt` |
| Cycle Time (avg) | **N/D** | < 3 dias | `doneAt - inProgressAt` |
| Cycle Time Review (avg) | **N/D** | < 1.5 dias | `doneAt - reviewAt` |
| Throughput/semana | **N/D** (só snapshot) | > 20 cards | Count `doneAt` por semana |
| Flow Efficiency | **N/D** | > 40% | Cycle Time / Lead Time |
| WIP Violations | 0 (sem limites) | 0 | Validação moveCard |
| Blockers/semana | **N/D** (não rastreado) | < 3 | Campo `blockedAt` |
| Aging WIP (>10d) | **N/D** | 0 | `inProgressAt` + now |

---

## 9. Decisão de Medição Pós-Implementação (Após 2 Sprints)

```python
def measure_improvement_impact(baseline_metrics):
    current = collect_metrics(board_id, period="last_2_sprints")
    
    comparison = {}
    for metric in ["lead_time_p85", "cycle_time_avg", "throughput_per_week", 
                   "flow_efficiency", "wip_violations", "blockers_total", "aging_wip_10d"]:
        b = baseline_metrics.get(metric)
        c = current.get(metric)
        if b and c:
            change = ((c - b) / b) * 100
            improved = change < 0 if "time" in metric or "violation" in metric or "blocker" in metric or "aging" in metric else change > 0
            comparison[metric] = {"baseline": b, "current": c, "change_pct": change, "improved": improved}
    
    improved_ratio = sum(1 for v in comparison.values() if v["improved"]) / len(comparison)
    
    if improved_ratio >= 0.6: return "ADOTAR"
    elif improved_ratio >= 0.3: return "AJUSTAR"
    else: return "DESCARTAR"
```

---

## 10. Referências Rápidas para Agentes

| Documento | Localização | Uso |
|-----------|-------------|-----|
| **STAGEOS-MAPEAMENTO.md** | Root do projeto | **Leitura obrigatória antes de qualquer alteração** |
| **tasks.js** | `src/js/modules/tasks.js` | Kanban core — columns, cards, drag-drop, WIP, multiplayer |
| **store.js** | `src/js/store.js` | Store central — actions pattern, persist, subscribers |
| **collab.js** | `src/js/collab.js` | Multiplayer engine — WebSocket, cursors, co-edit, hub |
| **theme.css** | `src/styles/theme.css` | Design tokens — cores, z-index, regras semânticas |
| **templates.js** | `src/js/templates.js` | Catálogo módulos, presets, layouts, módulos padrão |
| **electron/main.js** | `electron/main.js` | Main process — IPC handlers, window, tray, updater |
| **package.json** | Root | Version real (1.4.0), scripts, deps, builder config |

---

**Próxima Ação Recomendada:** Criar os 8 cards de melhoria no board STAGE-OS (módulo Tasks) e iniciar Sprint 1 com "Instrumentar Timestamps" + "WIP Limits" + "Aging WIP Badge".