import test from "node:test";
import assert from "node:assert/strict";
import { calculateBreakEvenMetrics, computeHubMenuPosition } from "./ui-geometry.js";

test("calculateBreakEvenMetrics calculates tickets, revenue, profit, and break-even accurately", () => {
  const res = calculateBreakEvenMetrics({
    baseCapacity: 400,
    occupancyPct: 75,
    avgPrice: 100,
    totalCosts: 18400,
    feeRate: 0.08
  });

  assert.equal(res.baseCapacity, 400);
  assert.equal(res.occupancyPct, 75);
  assert.equal(res.simTickets, 300);
  assert.equal(res.simGross, 30000);
  assert.equal(Math.round(res.simNet), 27600);
  assert.equal(Math.round(res.simProfit), 9200);
  assert.equal(res.breakEvenTickets, 200);
  assert.equal(res.breakEvenPct, 50);
  assert.equal(res.isProfitable, true);
});

test("calculateBreakEvenMetrics reacts cleanly to baseCapacity edits and clamps invalid values", () => {
  const lowCap = calculateBreakEvenMetrics({
    baseCapacity: 100,
    occupancyPct: 50,
    avgPrice: 50,
    totalCosts: 5000,
    feeRate: 0
  });
  assert.equal(lowCap.simTickets, 50);
  assert.equal(lowCap.breakEvenTickets, 100);
  assert.equal(lowCap.breakEvenPct, 100);
  assert.equal(lowCap.isProfitable, false);

  const highCap = calculateBreakEvenMetrics({
    baseCapacity: 500,
    occupancyPct: 50,
    avgPrice: 50,
    totalCosts: 5000,
    feeRate: 0
  });
  assert.equal(highCap.simTickets, 250);
  assert.equal(highCap.breakEvenPct, 20);
  assert.equal(highCap.isProfitable, true);

  const invalid = calculateBreakEvenMetrics({
    baseCapacity: -10,
    occupancyPct: 150,
    avgPrice: 50,
    totalCosts: 0,
    feeRate: 0
  });
  assert.equal(invalid.baseCapacity, 1);
  assert.equal(invalid.occupancyPct, 100);
  assert.equal(invalid.breakEvenTickets, 0);
});

test("computeHubMenuPosition adapts cleanly across all 4 corners and never clips viewport", () => {
  const vw = 1440;
  const vh = 900;
  const menuW = 300;
  const menuH = 420;
  const margin = 12;

  const corners = [
    { name: "top-left", orbRect: { left: 12, top: 12, right: 64, bottom: 64, width: 52, height: 52 }, expectedSide: "right", expectedVAlign: "top" },
    { name: "bottom-left", orbRect: { left: 12, top: 824, right: 64, bottom: 876, width: 52, height: 52 }, expectedSide: "right", expectedVAlign: "bottom" },
    { name: "top-right", orbRect: { left: 1364, top: 12, right: 1416, bottom: 64, width: 52, height: 52 }, expectedSide: "left", expectedVAlign: "top" },
    { name: "bottom-right", orbRect: { left: 1364, top: 824, right: 1416, bottom: 876, width: 52, height: 52 }, expectedSide: "left", expectedVAlign: "bottom" }
  ];

  for (const c of corners) {
    const pos = computeHubMenuPosition({
      orbRect: c.orbRect,
      menuWidth: menuW,
      menuHeight: menuH,
      viewportWidth: vw,
      viewportHeight: vh,
      margin
    });

    assert.equal(pos.side, c.expectedSide, `${c.name} side`);
    assert.equal(pos.vAlign, c.expectedVAlign, `${c.name} vAlign`);
    assert.ok(pos.left >= margin, `${c.name} left >= margin (${pos.left})`);
    assert.ok(pos.top >= margin, `${c.name} top >= margin (${pos.top})`);
    assert.ok(pos.left + menuW <= vw - margin, `${c.name} right within viewport`);
    assert.ok(pos.top + menuH <= vh - margin, `${c.name} bottom within viewport`);
  }
});

test("computeHubMenuPosition stays inside narrow mobile viewports", () => {
  const pos = computeHubMenuPosition({
    orbRect: { left: 320, top: 760, right: 372, bottom: 812, width: 52, height: 52 },
    menuWidth: 300,
    menuHeight: 460,
    viewportWidth: 390,
    viewportHeight: 844,
    margin: 12
  });

  assert.ok(pos.left >= 12);
  assert.ok(pos.top >= 12);
  assert.ok(pos.left + 300 <= 390 - 12);
  assert.ok(pos.top + 460 <= 844 - 12);
});
