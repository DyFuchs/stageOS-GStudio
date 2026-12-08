import test from "node:test";
import assert from "node:assert/strict";

import {
  UndoHistory,
  estimateJsonBytes,
  formatBytes,
  assessFirestorePayloadSize,
  validateBackupPayload,
  FIRESTORE_DOC_LIMIT_BYTES
} from "./storage-engine.js";
import { ErrorLogBuffer } from "./error-boundary.js";
import { createLifecycleScope } from "./lifecycle.js";
import {
  mergeEntityList,
  detectRevisionConflict,
  mergeSharedProjects
} from "./cloud-merge.js";
import {
  detectDelimiter,
  parseDelimited,
  colLettersToIndex,
  normalizeColumnKey
} from "./spreadsheet.js";
import {
  computeTicketingSummary,
  computeLedgerSummary,
  computeBreakEvenScenario
} from "./finance-calc.js";
import {
  debounce,
  paginateItems,
  sanitizeRichHtml,
  htmlToPlainText,
  normalizePhoneDigits
} from "./helpers.js";

test("UndoHistory enforces entry cap, byte budget, and undo/redo symmetry", () => {
  const history = new UndoHistory({ maxEntries: 3, maxBytesPerProject: 400 });
  const pid = "proj-1";

  history.push(pid, "Passo 1", { name: "V1", data: "a".repeat(50) });
  history.push(pid, "Passo 2", { name: "V2", data: "b".repeat(50) });
  history.push(pid, "Passo 3", { name: "V3", data: "c".repeat(50) });
  history.push(pid, "Passo 4", { name: "V4", data: "d".repeat(50) });

  assert.equal(history.canUndo(pid), true);
  assert.equal(history.canRedo(pid), false);
  assert.ok(history.getStats(pid).undoCount <= 3);

  const undone = history.undo(pid, { name: "V5", data: "e".repeat(50) });
  assert.equal(undone.ok, true);
  assert.equal(undone.snapshot.name, "V4");
  assert.equal(history.canRedo(pid), true);

  const redone = history.redo(pid, undone.snapshot);
  assert.equal(redone.ok, true);
  assert.equal(redone.snapshot.name, "V5");

  // Byte budget eviction keeps newest snapshot even when large
  const tight = new UndoHistory({ maxEntries: 10, maxBytesPerProject: 120 });
  tight.push(pid, "Big 1", { payload: "x".repeat(100) });
  tight.push(pid, "Big 2", { payload: "y".repeat(100) });
  assert.equal(tight.getStats(pid).undoCount, 1);
  assert.equal(tight.undo(pid, { payload: "cur" }).snapshot.payload, "y".repeat(100));
});

test("assessFirestorePayloadSize & formatBytes report accurate thresholds", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatBytes(2 * 1024 * 1024), "2.00 MB");

  const small = assessFirestorePayloadSize({ id: "p1", name: "Show", tasks: [] });
  assert.equal(small.status, "ok");
  assert.ok(small.bytes > 0 && small.bytes < FIRESTORE_DOC_LIMIT_BYTES);

  const big = assessFirestorePayloadSize({ id: "p1", blob: "z".repeat(820_000) });
  assert.equal(big.status, "warning");

  const huge = assessFirestorePayloadSize({ id: "p1", blob: "z".repeat(1_010_000) });
  assert.equal(huge.status, "critical");
  assert.ok(estimateJsonBytes({ a: 1 }) > 0);
});

test("validateBackupPayload validates workspace, single-project, warnings, and invalid files", () => {
  const ws = validateBackupPayload({
    projects: [
      { id: "p1", name: "Festival", tasks: [{ id: "t1" }], finance: { ledger: [{ id: "l1" }] }, crm: [] },
      { id: "p2", name: "", tasks: [], crm: [{ id: "c1" }] }
    ]
  });
  assert.equal(ws.valid, true);
  assert.equal(ws.mode, "workspace");
  assert.equal(ws.summary.projectCount, 2);
  assert.equal(ws.summary.totalTasks, 1);
  assert.equal(ws.summary.totalLedger, 1);
  assert.equal(ws.summary.totalCrm, 1);
  assert.equal(ws.warnings.length, 1);

  const single = validateBackupPayload({ id: "p9", name: "Show Solo", tasks: [{ id: "t1" }] });
  assert.equal(single.valid, true);
  assert.equal(single.mode, "single-project");

  const bad = validateBackupPayload({ foo: "bar" });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.length >= 1);
});

test("ErrorLogBuffer caps entries as a ring buffer and exports JSON report", () => {
  const buf = new ErrorLogBuffer(3);
  buf.record("test", new Error("E1"));
  buf.record("test", new Error("E2"));
  buf.record("test", new Error("E3"));
  buf.record("test", new Error("E4"));

  assert.equal(buf.list().length, 3);
  assert.deepEqual(buf.list().map(e => e.message), ["E4", "E3", "E2"]);
  const report = JSON.parse(buf.toReportJson({ appVersion: "1.2.7" }));
  assert.equal(report.errors.length, 3);
  assert.equal(report.meta.appVersion, "1.2.7");
});

test("createLifecycleScope cleans up AbortSignal listeners, timers, and custom teardowns", () => {
  const scope = createLifecycleScope("test-scope");
  const target = new EventTarget();
  let calls = 0;
  let cleaned = 0;

  scope.on(target, "ping", () => { calls++; });
  scope.addCleanup(() => { cleaned++; });
  scope.setTimeout(() => { calls += 100; }, 50);

  target.dispatchEvent(new Event("ping"));
  assert.equal(calls, 1);

  scope.dispose();
  target.dispatchEvent(new Event("ping"));
  assert.equal(calls, 1);
  assert.equal(cleaned, 1);
  assert.equal(scope.stats().timeouts, 0);
  assert.equal(scope.stats().listeners, 0);
});

test("cloud-merge merges disjoint edits cleanly and flags same-item collisions", () => {
  assert.equal(detectRevisionConflict({ localRev: 2, remoteRev: 4, hasLocalPendingChanges: true }).conflict, true);
  assert.equal(detectRevisionConflict({ localRev: 2, remoteRev: 4, hasLocalPendingChanges: false }).conflict, false);

  const localProj = {
    id: "p1",
    name: "Turnê",
    rev: 2,
    tasks: [
      { id: "T1", title: "Som Local", updatedAt: 200 },
      { id: "T2", title: "Luz Nova Local", updatedAt: 300 }
    ],
    finance: {
      ledger: [{ id: "L1", desc: "Gerador", amount: -1000, updatedAt: 100 }],
      ticketing: { lots: [{ id: "LOT1", name: "Lote 1", sold: 50, updatedAt: 100 }] }
    },
    crm: []
  };

  const remoteProj = {
    id: "p1",
    name: "Turnê",
    rev: 4,
    tasks: [
      { id: "T1", title: "Som Remoto", updatedAt: 500 },
      { id: "T3", title: "Palco Remoto", updatedAt: 400 }
    ],
    finance: {
      ledger: [
        { id: "L1", desc: "Gerador", amount: -1000, updatedAt: 100 },
        { id: "L2", desc: "Bar", amount: 5000, updatedAt: 350 }
      ],
      ticketing: { lots: [{ id: "LOT1", name: "Lote 1", sold: 50, updatedAt: 100 }] }
    },
    crm: []
  };

  const result = mergeSharedProjects(localProj, remoteProj);
  assert.equal(result.project.tasks.length, 3);
  assert.equal(result.project.tasks.find(t => t.id === "T1").title, "Som Remoto");
  assert.equal(result.project.finance.ledger.length, 2);
  assert.equal(result.project.rev, 5);
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].id, "T1");

  const listMerge = mergeEntityList([{ id: "A", v: 1 }], [{ id: "B", v: 2 }], "crm");
  assert.equal(listMerge.merged.length, 2);
  assert.equal(listMerge.conflicts.length, 0);
});

test("spreadsheet utilities detect delimiters, parse quoted CSV/TSV, and decode Excel columns", () => {
  assert.equal(detectDelimiter("nome;valor;data\nPalco;1200;2026-05-01"), ";");
  assert.equal(detectDelimiter("nome\tvalor\tdata\nPalco\t1200\t2026-05-01"), "\t");

  const parsed = parseDelimited('\uFEFF"Nome","Descrição","Valor"\n"Som ""PA""","Line array, sub","4500,50"');
  assert.equal(parsed.rows.length, 2);
  assert.deepEqual(parsed.rows[0], ["Nome", "Descrição", "Valor"]);
  assert.deepEqual(parsed.rows[1], ['Som "PA"', "Line array, sub", "4500,50"]);

  assert.equal(colLettersToIndex("A1"), 0);
  assert.equal(colLettersToIndex("Z9"), 25);
  assert.equal(colLettersToIndex("AA1"), 26);
  assert.equal(normalizeColumnKey("Preço Líquido (R$)"), "preco liquido r");
});

test("finance-calc computes ticketing, ledger, and break-even projections accurately", () => {
  const tick = computeTicketingSummary({
    platformFeePct: 10,
    lots: [
      { qty: 100, sold: 80, price: 50 },
      { qty: 200, sold: 100, price: 80 }
    ]
  });
  assert.equal(tick.totalCapacity, 300);
  assert.equal(tick.totalSold, 180);
  assert.equal(tick.grossRevenue, 12000);
  assert.equal(tick.totalFees, 1200);
  assert.equal(tick.netRevenue, 10800);
  assert.equal(tick.sellThroughPct, 60);

  const led = computeLedgerSummary([
    { type: "income", amount: 15000, status: "pago" },
    { type: "expense", amount: 9000, status: "pendente", reimbursement: true }
  ]);
  assert.equal(led.balance, 6000);
  assert.equal(led.marginPct, 40);
  assert.equal(led.reimbursementsPending, 9000);

  const be = computeBreakEvenScenario({
    fixedCosts: 10000,
    variableCostPerAttendee: 20,
    avgTicketPrice: 100,
    extraRevenuePerAttendee: 20,
    baseCapacity: 200,
    projectedOccupancyPct: 80
  });
  assert.equal(be.contributionMargin, 100);
  assert.equal(be.breakEvenAttendees, 100);
  assert.equal(be.breakEvenOccupancyPct, 50);
  assert.equal(be.projectedAttendees, 160);
  assert.equal(be.projectedProfit, 6000);
  assert.equal(be.viable, true);
});

test("helpers debounce, paginateItems, sanitizeRichHtml, htmlToPlainText, and normalizePhoneDigits", async () => {
  let count = 0;
  let lastVal = "";
  const debounced = debounce((v) => { count++; lastVal = v; }, 25);
  debounced("a");
  debounced("ab");
  debounced("abc");
  await new Promise(r => setTimeout(r, 45));
  assert.equal(count, 1);
  assert.equal(lastVal, "abc");

  const p = paginateItems(Array.from({ length: 130 }, (_, i) => i + 1), 2, 60);
  assert.equal(p.page, 2);
  assert.equal(p.totalPages, 3);
  assert.equal(p.items.length, 60);
  assert.equal(p.items[0], 61);
  assert.equal(p.startIndex, 60);
  assert.equal(p.endIndex, 120);

  const safe = sanitizeRichHtml('<p onclick="evil()">Ok</p><script>alert(1)</script><a href="javascript:evil()">x</a>');
  assert.equal(safe.includes("<script"), false);
  assert.equal(safe.includes("onclick"), false);
  assert.equal(safe.includes("javascript:"), false);
  assert.equal(htmlToPlainText("<p>Olá <b>Mundo</b></p>"), "Olá Mundo");
  assert.equal(normalizePhoneDigits("+55 (11) 98765-4321"), "5511987654321");
});
