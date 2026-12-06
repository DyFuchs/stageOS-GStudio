# STAGE//OS — Mapeamento Arquitetural Atualizado (v1.9)

Aplicativo Desktop **Electron** (HTML5 + CSS3 + ES Modules nativos, sem bundler, offline-first) para gestão completa de eventos, shows e projetos com colaboração multiplayer em tempo real (WebSocket), integração **Shotgun Smartboard API**, hub unificado de **Mensagens & Agentes IA**, janelas flutuantes com snap magnético, editor Rich Text completo com templates `/` e biblioteca 100% SVG inline.

---

## 1. Estrutura de Diretórios

```text
stageos-electron-v1.4/
├── package.json                  # Configuração Electron + electron-builder (DyFuchs/stageOS)
├── electron/
│   ├── main.js                   # Main Process: BrowserWindow, IPCs (Host WS dual-stack, Agent HTTP API 4789, Auto-Updater manual, Backups rotativos, PDF printToPDF, Proxy Shotgun HTTPS, Pick/Read/Save arquivos locais)
│   └── preload.js                # ContextBridge seguro (window.electronAPI)
├── server/
│   └── collab-server.js          # Servidor WebSocket standalone dual-stack com tokens Host/Participante
├── cli/
│   └── stageos.js                # CLI local conectada à Agent HTTP API (127.0.0.1:4789)
├── mcp/
│   └── server.js                 # Servidor MCP para agentes externos (stdio)
├── scripts/
│   └── health-check.js           # Verificador automatizado de invariantes arquiteturais
└── src/
    ├── index.html                # Shell responsivo, sidebar redimensionável (#sidebarResizeHandle), topbar (Ctrl+K, Lixeira, Atalhos), #collabHubRoot
    ├── styles/
    │   ├── theme.css             # Design system SVG/glassmorphism, 6 presets, janelas .ufw-window + snap, .rt-toolbar compacta, Gantt, Pipeline, Run-of-Show, Portfólio, Break-Even, @media print
    │   ├── chat-fixes.css        # Balões de chat, seleção múltipla, anexos/drag-drop, auditoria IA, emoji picker completo
    │   ├── overview-modular.css  # Grid modular do Overview e barra inferior (dock)
    │   └── notifications.css     # Sino da topbar, badge vermelho, dropdown e botão check (✓)
    └── js/
        ├── app.js                # Bootstrap, roteamento de 12 módulos, Paleta Ctrl+K + Busca Global, Undo/Redo (Ctrl+Z/Y), Lixeira 30d, Atalhos (?), Lembretes nativos, Auto-Backup agendado, Export PDF
        ├── store.js              # Estado global reativo (v7): migração defensiva, Undo/Redo, Lixeira 30d, richTemplates, aiProfiles, shotgunApiKey, categoryBudgets, savedFilters, agentActionLog
        ├── collab.js             # Motor multiplayer WebSocket + Bolinha unificada "Acesso Rápido" (Hub + Highlight timeout + Membros + Janelas + Snap & Grupos)
        ├── mentions.js           # Autocomplete @menções (Tarefas, CRM, Notas, Arquivos, Finanças, Equipe, Tags, Bots) em bold+sublinhado sem '@'
        ├── templates.js          # Catálogo de 12 módulos (SVG), 6 presets de cores, templates de projetos e pacote Demo
        ├── utils/
        │   ├── helpers.js        # esc, fmtBRL, uid, nextSeqId, parseLocalDate, renderSafeMarkdown (DOMPurify), bindPanelResize
        │   ├── icons.js          # Biblioteca completa de ícones SVG inline (svgIcon, ICONS, hasIcon)
        │   ├── emoji-catalog.js  # Seletor completo de emojis em 10 abas com busca PT/EN (openFullEmojiPicker)
        │   ├── richtext.js       # Editor Rich Text compacto (formatação, cores inline, checklists interativos, @menções, /templates com variáveis dinâmicas, contador .rt-footer)
        │   ├── window-manager.js # Janelas flutuantes universais arrastáveis, redimensionáveis, minimizáveis, Maximizar/Foco (.ufw-maximized) e Snap magnético com Grupos
        │   ├── shotgun.js        # Cliente Shotgun Smartboard API + importador CSV/XLSX para Lotes, Vendas e CRM
        │   └── reactions.js      # Picker de reações emoji compartilhado
        └── modules/              # 12 Módulos Principais + Utilitários
            ├── overview.js       # Dashboard modular + Modo Apresentação (Resumo Executivo) + Portfólio Multi-Projetos + Export PDF
            ├── overview-cards.js # 8 cards modulares com alertas de contas pendentes e tarefas bloqueadas
            ├── tasks.js          # Lista + Kanban (Config. Kanban sincronizada) + Timeline/Gantt, Dependências (blockedBy), Cronômetro, Seleção em Lote, Filtros Salvos, Subtarefas e Duplicar
            ├── finance.js        # Multi-Workbook/Sheet, Import/Export CSV/XLSX, Shotgun API/CSV, Fluxo de Caixa SVG, Simulador Break-Even, Taxas/Impostos, Rateio Simples/Complexo, Reembolsos, Orçado vs Realizado, PayStatus/Parcelamento, Comprovante NF-e e PDF
            ├── crm.js            # Cards/Lista/Tabela/Pipeline Kanban, Shotgun API/CSV, Duplicados/Mesclar, Seleção em Lote, Filtros Salvos, Histórico de Interações, Mensagens Rápidas WA/Email
            ├── calendar.js       # Mensal + Agenda Semanal + Run-of-Show/Lineup (Roteiro PDF) + Exportar .ics
            ├── notes.js          # Editor Rich Text com autosave, Pastas/Categorias, Fixar (Pin), Duplicar, Exportar .md/PDF e Backlinks ("Citado em...")
            ├── files.js          # Biblioteca de anexos/links com descrição Rich Text, origem Chat/Local/Link e download
            ├── tags.js           # Central de tags (Cards/Lista/Tabela), Multi-seleção, Mesclar Tags e janela flutuante de detalhes cruzados
            ├── rich-templates.js # Biblioteca de Templates Rich Text (/comando + variáveis {{projeto}}/{{data}}/{{cidade}}/{{usuario}}/{{hoje}} + Export/Import JSON)
            ├── ai-chat.js        # Mensagens unificadas (4 submenus SVG, Grupos, DMs, Salvas, Fixadas, Busca, Quote Reply, Upload/Drag-Drop, Log de Pensamento SSE c/ 23 variações, Botão Copiar, Re-gerar, Aprovação Manual, Auditoria IA + Desfazer, Ata/Resumo, Export .md, Token Meter, Prompts /)
            ├── team.js           # 3 abas (Equipe & Membros c/ 6 ações + Workload + Contagem D-XX + Perfil Flutuante c/ Permissões hierárquicas, Mural Rich Text c/ Auto-Organizar + Export SVG, Cargos & Permissões)
            ├── notifications.js  # Central de notificações (ícone ✓)
            ├── auto-update.js    # Fluxo manual de verificação/download/confirmação via GitHub Releases
            └── settings.js       # 4 abas: Perfil & Geral (Bio, Avatar, Redes, PIX, GitHub, Shotgun, Lembretes), Agentes de IA, Atualizações & Backups (Backups rotativos, Duplicar Projeto, Diagnóstico) e Versões
```

---

## 2. Regras & Invariantes do Projeto

1. **Zero diálogos nativos:** Nunca usar `confirm()`, `alert()` ou `prompt()`. Utilizar sempre `ui.confirmModal`, `ui.promptModal` e `ui.toast`.
2. **Sanitização obrigatória:** Todo texto dinâmico inserido via `innerHTML` passa por `esc()`; conteúdos Markdown e Rich Text passam por `DOMPurify`.
3. **Semântica financeira estrita:** Valores monetários positivos usam `.c-pos` e negativos `.c-neg` (nunca cores neon decorativas).
4. **UI 100% SVG inline:** Todos os ícones de interface usam `svgIcon(...)` (emojis permanecem livres apenas no conteúdo do usuário e no seletor de emojis).
5. **Atualizações 100% manuais:** `autoUpdater.autoDownload = false` e `autoUpdater.autoInstallOnAppQuit = false`.
6. **Offline-first:** Nenhum script externo via CDN em `src/index.html`; todos os gráficos (Fluxo de Caixa, Throughput, Saúde, Gantt) são renderizados nativamente em SVG/CSS.
