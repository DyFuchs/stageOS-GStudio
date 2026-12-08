// scripts/health-check.js
// STAGE//OS Automated Integrity & Architectural Invariants Check (v1.9)

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");

const mustContainChecks = [
  // Core & Build Metadata
  { file: "package.json", pattern: '"owner": "DyFuchs"', context: "GitHub Releases owner DyFuchs" },
  { file: "package.json", pattern: '"repo": "stageOS"', context: "GitHub Releases repo stageOS" },
  { file: "src/index.html", pattern: 'id="collabHubRoot"', context: "Unified Acesso Rápido / Collab Hub container in HTML" },
  { file: "src/index.html", pattern: 'id="sidebarResizeHandle"', context: "Draggable sidebar resizer handle in HTML" },
  { file: "src/index.html", pattern: "overview-modular.css", context: "Overview modular stylesheet linked" },
  { file: "src/index.html", pattern: 'rel="manifest"', context: "PWA manifest linked in HTML" },
  { file: "src/manifest.json", pattern: '"display": "standalone"', context: "PWA manifest standalone display mode" },
  { file: "src/sw.js", pattern: "CACHE_VERSION", context: "Service Worker cache versioning present" },

  // Safe Auto-Update Policy & Electron IPCs
  { file: "electron/main.js", pattern: "autoUpdater.autoDownload = false", context: "Auto-update never auto-downloads" },
  { file: "electron/main.js", pattern: "autoUpdater.autoInstallOnAppQuit = false", context: "Auto-update never silently installs on quit" },
  { file: "electron/main.js", pattern: "shotgun:request", context: "Shotgun HTTPS proxy IPC in Electron main" },
  { file: "electron/main.js", pattern: "backup:save", context: "Rotating local auto-backup IPC in Electron main" },
  { file: "electron/main.js", pattern: "app:exportPdf", context: "Native PDF export IPC in Electron main" },
  { file: "src/js/modules/auto-update.js", pattern: "openDownloadedConfirmation", context: "3-option update confirmation modal" },

  // Phase 1-4 Architecture: Storage, Error Boundary, Lifecycle, Merge, PWA, Hardening, Engines
  { file: "src/js/utils/storage-engine.js", pattern: "export class UndoHistory", context: "Memory-bounded UndoHistory + IndexedDB hybrid storage engine" },
  { file: "src/js/utils/error-boundary.js", pattern: "export function runInModuleBoundary", context: "Module Error Boundary & Diagnostics buffer" },
  { file: "src/js/utils/lifecycle.js", pattern: "export const moduleLifecycle", context: "AbortController-based module & modal lifecycle manager" },
  { file: "src/js/utils/cloud-merge.js", pattern: "export function mergeSharedProjects", context: "Conflict-safe shared project merge engine" },
  { file: "src/js/utils/pwa-manager.js", pattern: "export const pwaManager", context: "PWA registration, install prompt & offline queue badge manager" },
  { file: "src/js/utils/spreadsheet.js", pattern: "export async function parseXlsxBuffer", context: "Unified CSV/TSV/XLSX spreadsheet parser" },
  { file: "src/js/utils/finance-calc.js", pattern: "export function computeBreakEvenScenario", context: "Pure financial & break-even calculation engine" },
  { file: "src/js/utils/shotgun-hub.js", pattern: "export function openShotgunHubModal", context: "Unified Shotgun integration hub modal" },
  { file: "server/http-hardening.js", pattern: "serveCompressedStatic", context: "HTTP security headers, rate limiter, ETag & Brotli/Gzip module" },
  { file: "firestore.rules", pattern: "incoming().rev >= existing().rev", context: "Firestore optimistic revision monotonicity check" },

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

function collectJsFiles(dir) {
  const files = [];
  if (!fs.existsSync(dir)) return files;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === "vendor" || ent.name === "node_modules") continue;
      files.push(...collectJsFiles(full));
    } else if ((ent.name.endsWith(".js") || ent.name.endsWith(".mjs")) && !ent.name.endsWith(".min.js")) {
      files.push(full);
    }
  }
  return files;
}

function scanForNativeDialogs(dir) {
  const hits = [];
  for (const full of collectJsFiles(dir)) {
    if (full.endsWith(".test.mjs") || full.endsWith(".test.js")) continue;
    const content = fs.readFileSync(full, "utf-8");
    const lines = content.split(/\r?\n/);
    lines.forEach((ln, idx) => {
      const t = ln.trim();
      if (t.startsWith("//") || t.startsWith("*")) return;
      const m = ln.match(/(?:^|[^.\w$])(confirm|alert|prompt)\s*\(/);
      if (m) hits.push(`${path.relative(ROOT, full)}:${idx + 1} -> ${m[1]}()`);
    });
  }
  return hits;
}

function checkJsSyntax(dirs) {
  const failures = [];
  let checked = 0;
  for (const dir of dirs) {
    for (const full of collectJsFiles(dir)) {
      checked++;
      try {
        // Parse ESM files cleanly via --input-type=module or standard --check for CJS server files
        const rel = path.relative(ROOT, full);
        const isClientEsm = rel.startsWith("src" + path.sep) || rel.endsWith(".mjs");
        if (isClientEsm && !rel.endsWith("sw.js")) {
          execFileSync(process.execPath, ["--check", "--input-type=module"], {
            input: fs.readFileSync(full, "utf-8"),
            stdio: ["pipe", "pipe", "pipe"]
          });
        } else {
          execFileSync(process.execPath, ["--check", full], { stdio: "pipe" });
        }
      } catch (err) {
        const stderr = err?.stderr ? String(err.stderr).trim().split("\n").slice(0, 4).join(" | ") : String(err.message);
        failures.push(`${path.relative(ROOT, full)}: ${stderr}`);
      }
    }
  }
  return { checked, failures };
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

  const syntax = checkJsSyntax([path.join(ROOT, "src", "js"), path.join(ROOT, "server")]);
  if (syntax.failures.length === 0) {
    console.log(`✅ Syntax check: ${syntax.checked} JS/MJS files parsed cleanly`);
    passed++;
  } else {
    console.log(`❌ Syntax errors (${syntax.failures.length}):\n   - ${syntax.failures.join("\n   - ")}`);
    errors++;
  }

  console.log(`\n📊 Health Check: ${passed} passed, ${errors} errors`);
  if (errors > 0) process.exitCode = 1;
}

runChecks();
