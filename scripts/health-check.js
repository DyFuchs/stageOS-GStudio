// scripts/health-check.js
// STAGE//OS Automated Integrity & Architectural Invariants Check (v1.9)

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");

const mustContainChecks = [
  // Core & Build Metadata
  { file: "package.json", pattern: '"owner": "DyFuchs"', context: "GitHub Releases owner DyFuchs" },
  { file: "package.json", pattern: '"repo": "stageOS"', context: "GitHub Releases repo stageOS" },
  { file: "src/index.html", pattern: 'id="collabHubRoot"', context: "Unified Acesso Rápido / Collab Hub container in HTML" },
  { file: "src/index.html", pattern: 'id="sidebarResizeHandle"', context: "Draggable sidebar resizer handle in HTML" },
  { file: "src/index.html", pattern: "overview-modular.css", context: "Overview modular stylesheet linked" },

  // Safe Auto-Update Policy & Electron IPCs
  { file: "electron/main.js", pattern: "autoUpdater.autoDownload = false", context: "Auto-update never auto-downloads" },
  { file: "electron/main.js", pattern: "autoUpdater.autoInstallOnAppQuit = false", context: "Auto-update never silently installs on quit" },
  { file: "electron/main.js", pattern: "shotgun:request", context: "Shotgun HTTPS proxy IPC in Electron main" },
  { file: "electron/main.js", pattern: "backup:save", context: "Rotating local auto-backup IPC in Electron main" },
  { file: "electron/main.js", pattern: "app:exportPdf", context: "Native PDF export IPC in Electron main" },
  { file: "src/js/modules/auto-update.js", pattern: "openDownloadedConfirmation", context: "3-option update confirmation modal" },

  // Shared Utilities & Design System
  { file: "src/js/utils/helpers.js", pattern: "renderSafeMarkdown", context: "Safe Markdown renderer with DOMPurify" },
  { file: "src/js/utils/icons.js", pattern: "export function svgIcon", context: "Inline SVG icon library" },
  { file: "src/js/utils/emoji-catalog.js", pattern: "export function openFullEmojiPicker", context: "10-tab searchable emoji picker" },
  { file: "src/js/utils/richtext.js", pattern: "export function mountRichTextEditor", context: "Rich Text editor with checklists, @mentions and /templates" },
  { file: "src/js/utils/window-manager.js", pattern: "export function openFloatingWindow", context: "Universal floating window manager with magnetic snap & focus mode" },
  { file: "src/js/utils/shotgun.js", pattern: "export async function syncShotgunToProject", context: "Shotgun Smartboard API & spreadsheet sync utility" },
  { file: "src/styles/theme.css", pattern: ".c-pos", context: "Semantic positive financial color class" },
  { file: "src/styles/theme.css", pattern: ".c-neg", context: "Semantic negative financial color class" },
  { file: "src/styles/theme.css", pattern: ".hub-icon-btn", context: "Hub Multiplayer horizontal icon bar CSS" },
  { file: "src/styles/theme.css", pattern: ".board-viewport", context: "Team Whiteboard viewport CSS" },
  { file: "src/styles/chat-fixes.css", pattern: ".multi-select-active", context: "Chat multi-select checkbox gutter CSS" },
  { file: "src/styles/notifications.css", pattern: ".notif-nav-btn", context: "Notification navigation button CSS" },

  // Store v7 & 12 Modules Contracts
  { file: "src/js/store.js", pattern: "pushUndoSnapshot", context: "Store Undo/Redo snapshot support" },
  { file: "src/js/store.js", pattern: "moveToTrash", context: "Store 30-day Trash support" },
  { file: "src/js/store.js", pattern: "DEFAULT_STAGEOS_AGENT_PROFILE", context: "Default StageBot agent profile exported" },
  { file: "src/js/modules/overview.js", pattern: "export function renderOverview", context: "Overview module with Presentation Mode & Portfolio" },
  { file: "src/js/modules/tasks.js", pattern: "setTasksOwnerFilter", context: "Tasks module with Gantt, Dependencies, Timer & Owner filter" },
  { file: "src/js/modules/finance.js", pattern: "export function renderFinance", context: "Finance module with Workbooks, Cashflow SVG, Break-Even & Shotgun" },
  { file: "src/js/modules/crm.js", pattern: "setCrmSearchFilter", context: "CRM module with Pipeline Kanban, Duplicates, Quick Msgs & Shotgun" },
  { file: "src/js/modules/calendar.js", pattern: "export function renderCalendar", context: "Calendar module with Monthly, Weekly, Run-of-Show & .ics export" },
  { file: "src/js/modules/notes.js", pattern: "export function renderNotes", context: "Notes module with Rich Text, Folders, Pin & Backlinks" },
  { file: "src/js/modules/files.js", pattern: "export function renderFiles", context: "Files module with Rich Text descriptions & Chat/Local sources" },
  { file: "src/js/modules/tags.js", pattern: "export function collectAllTags", context: "Tags module with Multi-select, Merge & Detail window" },
  { file: "src/js/modules/rich-templates.js", pattern: "export function renderRichTemplates", context: "Rich Templates module with /slash commands & dynamic variables" },
  { file: "src/js/modules/ai-chat.js", pattern: "openDirectMessageWith", context: "Mensagens module with DM, Thinking Log, Audit Drawer & Attachments" },
  { file: "src/js/modules/team.js", pattern: "handleIncomingTeamEvent", context: "Team module with Member Profiles, Workload, Countdown & Rich Mindmap" },
  { file: "src/js/modules/notifications.js", pattern: "export function notifyUpdate", context: "notifyUpdate exported" },
  { file: "src/js/modules/settings.js", pattern: "export function setSettingsActiveTab", context: "Settings module with Profile, AI Agents, Shotgun, Backups & Diagnostics" },
  { file: "src/js/collab.js", pattern: 'type: "auth"', context: "Collab WebSocket token auth handshake" },
  { file: "src/js/collab.js", pattern: "reaction-change", context: "Collab real-time reaction sync" }
];

const mustNotContainChecks = [
  { file: "src/index.html", pattern: "https://cdn.jsdelivr.net", context: "No external CDN runtime scripts (offline-first)" },
  { file: "src/styles/theme.css", pattern: ".ai-msg br { display: none", context: "No broken .ai-msg br hiding rule" },
  { file: "src/js/modules/settings.js", pattern: "SEU_USUARIO_GITHUB", context: "No placeholder GitHub owner" },
  { file: "src/js/modules/settings.js", pattern: "onAssetDownloadProgress?.(null)", context: "No invalid null callback unsubscription" }
];

function scanForNativeDialogs(dir) {
  const hits = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      hits.push(...scanForNativeDialogs(full));
    } else if (ent.name.endsWith(".js") && !ent.name.endsWith(".min.js")) {
      const content = fs.readFileSync(full, "utf-8");
      const lines = content.split(/\r?\n/);
      lines.forEach((ln, idx) => {
        const t = ln.trim();
        if (t.startsWith("//") || t.startsWith("*")) return;
        const m = ln.match(/(?:^|[^.\w$])(confirm|alert|prompt)\s*\(/);
        if (m) hits.push(`${path.relative(ROOT, full)}:${idx + 1} -> ${m[1]}()`);
      });
    }
  }
  return hits;
}

function runChecks() {
  let passed = 0;
  let errors = 0;

  for (const check of mustContainChecks) {
    const filePath = path.join(ROOT, check.file);
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, "utf-8").includes(check.pattern)) {
      console.log(`✅ ${check.file}: ${check.context}`);
      passed++;
    } else {
      console.log(`❌ ${check.file}: ${check.context} (Missing: ${check.pattern})`);
      errors++;
    }
  }

  for (const check of mustNotContainChecks) {
    const filePath = path.join(ROOT, check.file);
    if (fs.existsSync(filePath) && !fs.readFileSync(filePath, "utf-8").includes(check.pattern)) {
      console.log(`✅ ${check.file}: ${check.context}`);
      passed++;
    } else {
      console.log(`❌ ${check.file}: ${check.context} (Forbidden pattern found: ${check.pattern})`);
      errors++;
    }
  }

  const dialogHits = scanForNativeDialogs(path.join(ROOT, "src", "js"));
  if (dialogHits.length === 0) {
    console.log("✅ src/js/**: Zero native confirm()/alert()/prompt() calls");
    passed++;
  } else {
    console.log(`❌ src/js/**: Native dialogs found:\n   - ${dialogHits.join("\n   - ")}`);
    errors++;
  }

  console.log(`\n📊 Health Check: ${passed} passed, ${errors} errors`);
  if (errors > 0) process.exitCode = 1;
}

runChecks();
