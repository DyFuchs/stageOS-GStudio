# Strategic Plan: Agência Virtual de Prospecção B2B Automatizada

**Versão:** 1.0  
**Data:** 2026-12-05  
**Fundadora:** Diana (Dy_Fuchs)  
**Status:** Ativo — Fase Foundation

---

## 1. Visão Estratégica

> **Tornar a prospecção B2B de alto ticket acessível para PMEs de saúde, automotivo e imobiliário, usando tecnologia proprietária de extração Google Maps + WhatsApp + Notion CRM — com custo marginal near-zero e defensibilidade técnica real.**

### Missão
Entregar leads qualificados e reuniões agendadas para clínicas, mecânicas e imobiliárias através de uma stack tecnológica própria (Playwright headless, zero APIs pagas) que extrai dados frescos on-demand, faz outreach via WhatsApp wa.me e gerencia pipeline no Notion — tudo por uma fração do custo de agências tradicionais ou SDRs humanos.

### Princípios Norteadores
1. **Zero APIs pagas** — Toda extração é proprietária (Playwright), dados frescos on-demand
2. **Compliance blindado** — LGPD Art. 7º IX (legítimo interesse B2B), CFM/CFO respeitados, ZERO prospecção ativa de pacientes
3. **Custo marginal ~R$ 0** — Roda local na máquina do founder, sem cloud, sem tokens pagos (OmniRoute)
4. **Serviço done-for-you** — Não vendemos ferramenta, entregamos resultado (reuniões agendadas)
5. **Dogfooding obrigatório** — Usamos nossa própria ferramenta para captar nossos clientes

---

## 2. OKRs Trimestrais (Q1 2027: Jan-Mar)

### Objetivo 1: Validar Produto-Mercado com Primeiros Clientes Pagantes
| Key Result | Target | Owner | Status |
|---|---|---|---|
| KR1.1: Ferramenta MVP funcional (Maps → WhatsApp → Notion) | Deploy Foundation completo | specialist-dev-engineer | 🔄 Foundation phase |
| KR1.2: 50 clínicas prospectadas via própria ferramenta | 50 leads extraídos + outreach | especialista_atendimento_ia | ⏳ Aguarda Build |
| KR1.3: 5-10 reuniões de diagnóstico agendadas | 5-10 SQLs | especialista_fechamento_vendas | ⏳ Aguarda leads |
| KR1.4: 2-3 contratos assinados (R$ 1.500/mês + setup) | 2-3 clientes pagantes | especialista_fechamento_vendas | ⏳ Aguarda reuniões |
| KR1.5: Case study documentado do 1º cliente | 1 case study publicado | especialista_customer_success | ⏳ Pós-1º cliente |

### Objetivo 2: Estabelecer Operação Recorrente e Escalável
| Key Result | Target | Owner | Status |
|---|---|---|---|
| KR2.1: Kanban board populado com 11 roles recorrentes | Board agency-prospeccao-b2b ativo | fundadora_diretora | ✅ team-design.yml pronto |
| KR2.2: Notion workspaces criados (5 databases) | Workers, Tasks, Projects, KB, Metrics | publicador_operacoes | ⏳ Aguarda Kanban |
| KR2.3: Cost estimate validado (breakeven = 1 cliente) | cost-estimate.xlsx gerado | especialista_data_analytics | ⏳ Próxima etapa |
| KR2.4: SOPs documentadas para 3 processos core | Extração, Outreach, Onboarding | especialista_claudinho | ⏳ Foundation |
| KR2.5: Compliance checklist LGPD/CFM/CFO aprovado | Parecer legal assinado | especialista_legal_compliance | ⏳ Discovery concluído |

### Objetivo 3: Preparar Escala Pós-Validação
| Key Result | Target | Owner | Status |
|---|---|---|---|
| KR3.1: Job description SDR júnior definida + budget aprovado | 1 vaga aberta Mês 2 | fundadora_diretora | ⏳ Pós-2 clientes |
| KR3.2: Automação n8n para onboarding cliente | Workflow deployado | especialista_claudinho | ⏳ Foundation |
| KR3.3: Pipeline expansão nichos (mecânicas → imobiliárias) | ICP validado 2º nicho | pesquisador_mercado | ⏳ Mês 2 |
| KR3.4: Referral program estruturado (R$ 500/cliente) | Programa ativo | especialista_customer_success | ⏳ Pós-1º cliente |

---

## 3. Governança da Agência

### Estrutura de Decisão (RACI)

| Decisão | Responsible | Accountable | Consulted | Informed |
|---|---|---|---|---|
| Estratégia/OKRs trimestrais | fundadora_diretora | fundadora_diretora | Todos leads | Toda equipe |
| Aprovação briefings novos projetos | fundadora_diretora | fundadora_diretora | pesquisador_mercado, especialista_dev_engineer | Equipe projeto |
| Spend > R$ 100 (ferramentas, ads, contratações) | fundadora_diretora | fundadora_diretora | especialista_data_analytics | Financeiro |
| Deploy produção / Release | publicador_operacoes | auditor_qualidade | especialista_dev_engineer | Toda equipe |
| Publicação conteúdo externo | especialista_growth_marketing | fundadora_diretora | especialista_legal_compliance | - |
| Contratação novos roles | fundadora_diretora | fundadora_diretora | especialista_customer_success (budget) | Equipe afetada |
| Mudança compliance/regulatório | especialista_legal_compliance | fundadora_diretora | Todos | Toda equipe |

### Portas Humanas (HITL Gates) — Obrigatórias
1. **Estratégia** — Fundadora aprova antes de qualquer sprint iniciar (project_phases)
2. **Publicar** — Fundadora aprova antes de deploy produção, release notes, conteúdo externo
3. **Gastar** — Fundadora aprova qualquer spend > R$ 0 (OmniRoute = $0 tokens, mas ferramentas/ads/contratações custam)

### Cadências
| Ritual | Frequência | Participantes | Output |
|---|---|---|---|
| Weekly Review | Segundas 09:00 | Fundadora + Leads ativos | strategic-plan.md atualizado, OKRs tracking, decisões registradas |
| Sprint Planning | Início de sprint (2 sem) | Fundadora + Assignee da fase | Sprint backlog no Kanban |
| Sprint Review | Fim de sprint | Fundadora + Assignee + Auditor | Demo + audit-findings.json |
| QBR Clientes | Trimestral | especialista_customer_success + Fundadora | Health score, expansion, churn risk |
| Compliance Check | Mensal | especialista_legal_compliance | Checklist atualizado, riscos |

---

## 4. Métricas de Sucesso (North Star + Guardrails)

### North Star Metric
**Reuniões Qualificadas Agendadas / Mês** — Meta: 20/mês até Mês 3

### Leading Indicators
| Métrica | Target | Frequência | Owner |
|---|---|---|---|
| Leads extraídos/dia (própria ferramenta) | 100+ | Diária | especialista_dev_engineer |
| Taxa resposta WhatsApp (B2B) | >15% | Semanal | especialista_atendimento_ia |
| SQLs gerados/semana | 5+ | Semanal | especialista_fechamento_vendas |
| CAC (outbound próprio) | <R$ 500 | Mensal | especialista_data_analytics |
| Tempo setup novo cliente | <5 dias | Por cliente | especialista_customer_success |

### Guardrails (Não Negociáveis)
- ❌ **ZERO prospecção ativa de pacientes** (B2C) — ilegal CFM/CFO/LGPD
- ❌ **ZERO compra de bases de dados** — extração própria on-demand only
- ❌ **ZERO spend não aprovado** — Fundadora aprova todo gasto > R$ 0
- ❌ **ZERO deploy sem auditoria** — Auditor aprova release gates
- ✅ **LGPD compliance** — Opt-out claro, DPO, rate limiting, retenção 2 anos
- ✅ **Dogfooding** — Própria ferramenta para captar próprios clientes

---

## 5. Roadmap de Fases (NEXUS Adaptado)

| Fase | Status | Duração | Assignee | Critério de Saída |
|---|---|---|---|---|
| **Discovery** | ✅ Concluído | 2 sprints | pesquisador_mercado | discovery.yml + market-research.md validados |
| **Strategy** | ✅ Concluído | 1 sprint | fundadora_diretora | team-design.yml + strategic-plan.md + OKRs |
| **Foundation** | 🔄 **Próxima** | 3 sprints | especialista_dev_engineer | Infra, repos, CI/CD, ferramenta core MVP |
| **Build** | ⏳ Aguarda Foundation | 4 sprints | especialista_dev_engineer | MVP funcional end-to-end |
| **Harden** | ⏳ Aguarda Build | 2 sprints | auditor_qualidade | Testes, security, LGPD, performance, docs |
| **Launch** | ⏳ Aguarda Harden | 1 sprint | publicador_operacoes | Deploy prod, onboarding 1º clientes (dogfood) |
| **Scale** | ⏳ Futuro | 8 sprints | fundadora_diretora | SDR júnior, automações avançadas, novos nichos |

---

## 6. Riscos e Mitigação

| Risco | Probabilidade | Impacto | Mitigação | Owner |
|---|---|---|---|---|
| Google Maps muda estrutura / bloqueia Playwright | Média | Alto | Monitoramento contínuo, fallback Selenium, rate limiting adaptativo | especialista_dev_engineer |
| WhatsApp bloqueia wa.me links em massa | Baixa | Alto | Limite 1 msg/dia/contato, horário comercial, opt-out imediato, rotação IPs | especialista_atendimento_ia |
| Concorrente grande copia modelo (iClinic/Doctoralia) | Média | Médio | Moat técnico (Playwright proprietário), velocidade execução, cases reais | fundadora_diretora |
| Mudança regulatória (LGPD/CFM/CFO mais restritivo) | Baixa | Crítico | especialista_legal_compliance monitora, compliance-by-design | especialista_legal_compliance |
| Founder bottleneck (todas decisões passam por mim) | Alta | Médio | Delegar progressivamente: SDR júnior Mês 2, especialistas autônomos | fundadora_diretora |
| Burnout founder (1.5h/dia SDR + gestão + dev) | Média | Alto | Time-blocking rigoroso, contratação SDR prioridade, automações n8n | fundadora_diretora |

---

## 7. Decisões Registradas (Changelog)

| Data | Decisão | Contexto | Alternativas Consideradas | Status |
|---|---|---|---|---|
| 2026-12-05 | Nichos: Clínicas + Mecânicas + Imobiliárias | TAM/SAM/SOM validado, dor real, ticket ≥R$1k | Apenas clínicas, apenas B2B SaaS | ✅ Confirmado |
| 2026-12-05 | Stack: Playwright + CustomTkinter + wa.me + Notion | Zero APIs pagas, desktop local, custo R$0 | Selenium, API oficial WhatsApp, Airtable CRM | ✅ Confirmado |
| 2026-12-05 | Compliance: ZERO prospecção pacientes B2C | CFM 2.336/2023, CFO 271/2025, LGPD | "Fazer até onde der", comprar base com consentimento | ✅ Hard constraint |
| 2026-12-05 | Pricing: Setup R$1k + Mensal R$1.5k + Perf R$100/reunião | Benchmark AD PRO R$3-5k, eesier R$2k, Contact SDR R$6-11k | Só retainer, só performance, freemium | ✅ Validado |
| 2026-12-05 | Team: 11 roles recorrentes (expandido 11) | Complexidade: tech + sales + compliance + data + ops | Mínimo 3, Padrão 5, Completo 8+ | ✅ Confirmado |
| 2026-12-05 | Gateway IA: OmniRoute (custo $0 tokens) | Já configurado, mnrouter/local fallback | OpenRouter pago, Anthropic direto, OpenAI direto | ✅ Confirmado |
| 2026-12-05 | SDR Cadência: 8-12 dias úteis, 3-5 ligações/dia + WA, 2 chamadas/toque | Curso Bruno, densidade vence carisma | Cadência menor, só WhatsApp, só email | ✅ Adotado |

---

## 8. Próximos Passos Imediatos (Esta Semana)

1. **Fundadora** → Criar Kanban board `agency-prospeccao-b2b` com 11 cards recorrentes + project phases sequenciais
2. **Fundadora** → Disparar card **Foundation** (especialista_dev_engineer) — setup infra, repos, CI/CD, ferramenta core
3. **Pesquisador** → Entregar keywords priorizadas + canais para Growth Marketing (handoff Discovery→Growth)
4. **Legal** → Entregar compliance checklist LGPD/CFM/CFO para Fundadora (handoff Discovery→Legal)
5. **Data Analytics** → Gerar cost-estimate.xlsx (breakeven = 1 cliente com OmniRoute)
6. **Publicador** → Criar 5 databases Notion + sincronizar Workers/Tasks/Projects
7. **Fundadora** → Weekly review segunda-feira: validar OKRs Q1, aprovar Foundation sprint

---

*Documento vivo — atualizado nas Weekly Reviews às segundas-feiras. Versão 1.0 gerada em 2026-12-05 pela Fundadora & Diretora Estratégica.*