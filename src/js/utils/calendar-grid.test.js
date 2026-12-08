import test from "node:test";
import assert from "node:assert/strict";
import {
  HOUR_HEIGHT,
  parseHHMM,
  formatHHMM,
  snapMinutes,
  computeTimeBlockGeometry,
  layoutOverlappingBlocks,
  computeDropMinutesFromY,
  shiftEventTimePreservingDuration,
  extractTagsFromRichText,
  mergeUniqueTags
} from "./calendar-grid.js";

test("parseHHMM and formatHHMM round-trip valid times and reject invalid strings", () => {
  assert.equal(parseHHMM("00:00"), 0);
  assert.equal(parseHHMM("09:30"), 570);
  assert.equal(parseHHMM("23:59"), 1439);
  assert.equal(parseHHMM("25:00"), null);
  assert.equal(parseHHMM("Contínuo"), null);
  assert.equal(formatHHMM(570), "09:30");
  assert.equal(formatHHMM(1439), "23:59");
});

test("computeTimeBlockGeometry scales height proportionally with event duration", () => {
  const oneHour = computeTimeBlockGeometry({ startTime: "10:00", endTime: "11:00", hourHeight: 52 });
  const threeHours = computeTimeBlockGeometry({ startTime: "10:00", endTime: "13:00", hourHeight: 52 });
  const halfHour = computeTimeBlockGeometry({ startTime: "10:00", endTime: "10:30", hourHeight: 52 });

  assert.equal(oneHour.topPx, 520);
  assert.equal(oneHour.heightPx, 52);
  assert.equal(threeHours.heightPx, 156);
  assert.equal(threeHours.heightPx, oneHour.heightPx * 3);
  assert.equal(halfHour.heightPx, 26);

  // Missing endTime defaults cleanly to 60min
  const defaultDur = computeTimeBlockGeometry({ startTime: "14:00", endTime: "", hourHeight: HOUR_HEIGHT });
  assert.equal(defaultDur.durationMin, 60);
  assert.equal(defaultDur.heightPx, HOUR_HEIGHT);
});

test("layoutOverlappingBlocks assigns side-by-side columns to overlapping events", () => {
  const blocks = layoutOverlappingBlocks([
    { id: "a", startMin: 600, endMin: 720 }, // 10:00-12:00
    { id: "b", startMin: 630, endMin: 690 }, // 10:30-11:30 (overlaps a)
    { id: "c", startMin: 720, endMin: 780 }  // 12:00-13:00 (separate cluster)
  ]);

  const byId = Object.fromEntries(blocks.map(b => [b.id, b]));
  assert.equal(byId.a.colCount, 2);
  assert.equal(byId.b.colCount, 2);
  assert.notEqual(byId.a.colIndex, byId.b.colIndex);
  assert.equal(byId.c.colCount, 1);
  assert.equal(byId.c.colIndex, 0);
});

test("computeDropMinutesFromY and shiftEventTimePreservingDuration keep exact duration when dragged", () => {
  const dropMin = computeDropMinutesFromY(14.5 * 52, 52, 15);
  assert.equal(dropMin, 14 * 60 + 30);

  const shifted = shiftEventTimePreservingDuration("10:00", "12:30", dropMin);
  assert.equal(shifted.time, "14:30");
  assert.equal(shifted.endTime, "17:00");
  assert.equal(shifted.durationMin, 150);

  // Snaps cleanly to 15-min increments
  assert.equal(snapMinutes(608, 15), 615);
  assert.equal(snapMinutes(606, 15), 600);
});

test("extractTagsFromRichText captures both rich-text tag mentions and inline #hashtags while ignoring hex colors", () => {
  const html = `
    <p style="color:#00f0b5">Passagem de som no <span class="rt-mention" contenteditable="false" data-mention-type="tag" data-mention-id="Palco Principal" data-mention-label="Palco Principal">Palco Principal</span></p>
    <div>Conferir #Som, #Iluminacao e cor #ff2a85 + #som duplicada</div>
  `;
  const tags = extractTagsFromRichText(html);
  assert.deepEqual(tags, ["Palco Principal", "Som", "Iluminacao"]);

  const merged = mergeUniqueTags(["Palco Principal", "Logística"], tags);
  assert.deepEqual(merged, ["Palco Principal", "Logística", "Som", "Iluminacao"]);
});
