import test from "node:test";
import assert from "node:assert/strict";
import {
  isTextEditableTarget,
  detectKeyboardState,
  computeMobileStickyBudget,
  computeMobileSheetMetrics,
  detectDrawerSwipe,
  shouldCollapseToolbar
} from "./mobile-geometry.js";

test("isTextEditableTarget identifies text inputs, textareas, and contenteditable only", () => {
  assert.equal(isTextEditableTarget({ tagName: "INPUT", inputType: "text" }), true);
  assert.equal(isTextEditableTarget({ tagName: "INPUT", inputType: "search" }), true);
  assert.equal(isTextEditableTarget({ tagName: "TEXTAREA" }), true);
  assert.equal(isTextEditableTarget({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(isTextEditableTarget({ tagName: "INPUT", inputType: "checkbox" }), false);
  assert.equal(isTextEditableTarget({ tagName: "INPUT", inputType: "range" }), false);
  assert.equal(isTextEditableTarget({ tagName: "BUTTON" }), false);
});

test("detectKeyboardState detects virtual keyboard open when visualViewport shrinks", () => {
  const closed = detectKeyboardState({
    innerHeight: 844,
    visualViewportHeight: 844,
    isInputFocused: false
  });
  assert.equal(closed.keyboardOpen, false);
  assert.equal(closed.keyboardHeight, 0);
  assert.equal(closed.visibleHeight, 844);

  const open = detectKeyboardState({
    innerHeight: 844,
    visualViewportHeight: 510,
    visualViewportOffsetTop: 0,
    isInputFocused: true,
    isCoarsePointer: true
  });
  assert.equal(open.keyboardOpen, true);
  assert.equal(open.keyboardHeight, 334);
  assert.equal(open.visibleHeight, 510);
});

test("computeMobileStickyBudget enforces <= 15% sticky surface cap on 844px iPhone viewport", () => {
  const normal = computeMobileStickyBudget({
    viewportHeight: 844,
    topbarHeight: 52,
    bottomNavHeight: 56,
    keyboardOpen: false
  });
  assert.equal(normal.totalStickyPx, 108);
  assert.equal(normal.withinCap, true);

  const withKb = computeMobileStickyBudget({
    viewportHeight: 510,
    topbarHeight: 52,
    bottomNavHeight: 56,
    keyboardOpen: true
  });
  assert.equal(withKb.totalStickyPx, 52);
  assert.equal(withKb.withinCap, true);
});

test("computeMobileSheetMetrics lifts Acesso Rápido above bottom nav and hides chrome when keyboard opens", () => {
  const normal = computeMobileSheetMetrics({
    viewportHeight: 844,
    visibleHeight: 844,
    keyboardOpen: false,
    bottomNavHeight: 56,
    safeBottom: 0
  });
  assert.equal(normal.fabBottomPx, 68);
  assert.equal(normal.showBottomNav, true);
  assert.equal(normal.showFloatingOrb, true);

  const typing = computeMobileSheetMetrics({
    viewportHeight: 844,
    visibleHeight: 500,
    keyboardOpen: true,
    bottomNavHeight: 56
  });
  assert.equal(typing.showBottomNav, false);
  assert.equal(typing.showFloatingOrb, false);
  assert.equal(typing.maxSheetHeightPx, 488);
});

test("detectDrawerSwipe recognizes edge swipe open and drawer swipe close while ignoring vertical scroll", () => {
  assert.equal(
    detectDrawerSwipe({ startX: 12, startY: 300, endX: 110, endY: 315, isDrawerOpen: false }),
    "open"
  );
  assert.equal(
    detectDrawerSwipe({ startX: 150, startY: 300, endX: 250, endY: 310, isDrawerOpen: false }),
    "none"
  );
  assert.equal(
    detectDrawerSwipe({ startX: 220, startY: 300, endX: 100, endY: 312, isDrawerOpen: true }),
    "close"
  );
  // Predominantly vertical scroll should not trigger drawer
  assert.equal(
    detectDrawerSwipe({ startX: 10, startY: 300, endX: 80, endY: 500, isDrawerOpen: false }),
    "none"
  );
});

test("shouldCollapseToolbar collapses crowded toolbars and keeps minimal ones open", () => {
  assert.equal(shouldCollapseToolbar({ groupCount: 2, controlCount: 6, hasSegmentedControl: true, hasSearchOrFilter: true }), true);
  assert.equal(shouldCollapseToolbar({ groupCount: 1, controlCount: 2, hasSegmentedControl: true, hasSearchOrFilter: false }), false);
});
