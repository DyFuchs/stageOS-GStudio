/**
 * Pure mobile viewport, virtual keyboard, sticky budget, and touch gesture
 * calculations for STAGE//OS mobile UX. Decoupled from DOM globals for
 * deterministic unit testing with node:test.
 */

const TEXT_INPUT_TYPES = new Set([
  "text", "search", "email", "url", "tel", "password", "number", "date", "time", "datetime-local"
]);

export function isTextEditableTarget({ tagName = "", inputType = "", isContentEditable = false } = {}) {
  if (isContentEditable) return true;
  const tag = String(tagName || "").toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") {
    const t = String(inputType || "text").toLowerCase();
    return TEXT_INPUT_TYPES.has(t);
  }
  return false;
}

/**
 * Determines whether the mobile virtual keyboard is open and computes
 * the exact usable viewport height above the keyboard.
 */
export function detectKeyboardState({
  innerHeight = 844,
  visualViewportHeight = 844,
  visualViewportOffsetTop = 0,
  isInputFocused = false,
  isCoarsePointer = false,
  thresholdPx = 120
} = {}) {
  const fullH = Math.max(320, Number(innerHeight) || 844);
  const vvH = Math.max(160, Math.min(fullH, Number(visualViewportHeight) || fullH));
  const offsetTop = Math.max(0, Number(visualViewportOffsetTop) || 0);
  const delta = Math.max(0, Math.round(fullH - vvH));

  const shrunkByKeyboard = delta >= thresholdPx;
  const keyboardOpen = shrunkByKeyboard || (Boolean(isInputFocused) && Boolean(isCoarsePointer) && delta >= 60);

  return {
    keyboardOpen,
    keyboardHeight: keyboardOpen ? delta : 0,
    visibleHeight: Math.round(vvH),
    offsetTop: Math.round(offsetTop)
  };
}

/**
 * Computes the combined sticky header + bottom navigation height budget
 * to guarantee adherence to the 15% maximum sticky surface cap on mobile.
 */
export function computeMobileStickyBudget({
  viewportHeight = 844,
  topbarHeight = 52,
  bottomNavHeight = 56,
  keyboardOpen = false,
  maxRatio = 0.15
} = {}) {
  const vh = Math.max(320, Number(viewportHeight) || 844);
  const topH = Math.max(0, Number(topbarHeight) || 0);
  const navH = keyboardOpen ? 0 : Math.max(0, Number(bottomNavHeight) || 0);
  const totalStickyPx = Math.round(topH + navH);
  const stickyRatio = Number((totalStickyPx / vh).toFixed(4));
  return {
    totalStickyPx,
    stickyRatio,
    withinCap: stickyRatio <= maxRatio
  };
}

/**
 * Computes mobile bottom-sheet / fullscreen floating window metrics
 * taking keyboard visibility and bottom nav clearance into account.
 */
export function computeMobileSheetMetrics({
  viewportHeight = 844,
  visibleHeight = 844,
  keyboardOpen = false,
  bottomNavHeight = 56,
  safeBottom = 0
} = {}) {
  const effectiveH = Math.max(220, keyboardOpen ? Number(visibleHeight) || viewportHeight : Number(viewportHeight) || 844);
  const maxSheetHeightPx = keyboardOpen
    ? Math.max(200, Math.round(effectiveH - 12))
    : Math.max(260, Math.round(effectiveH * 0.86));
  const fabBottomPx = keyboardOpen
    ? 12
    : Math.round(Math.max(48, bottomNavHeight) + Math.max(0, safeBottom) + 12);

  return {
    effectiveHeightPx: Math.round(effectiveH),
    maxSheetHeightPx,
    fabBottomPx,
    showBottomNav: !keyboardOpen,
    showFloatingOrb: !keyboardOpen
  };
}

/**
 * Evaluates a horizontal touch swipe to decide whether to open or close
 * the slide-over navigation drawer while ignoring vertical scroll gestures.
 */
export function detectDrawerSwipe({
  startX = 0,
  startY = 0,
  endX = 0,
  endY = 0,
  isDrawerOpen = false,
  edgeZonePx = 28,
  minDistancePx = 56
} = {}) {
  const dx = endX - startX;
  const dy = endY - startY;
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);

  // Ignore predominantly vertical scrolls
  if (absX < minDistancePx || absX < absY * 1.35) {
    return "none";
  }

  if (!isDrawerOpen && startX <= edgeZonePx && dx >= minDistancePx) {
    return "open";
  }

  if (isDrawerOpen && dx <= -minDistancePx) {
    return "close";
  }

  return "none";
}

/**
 * Determines whether a toolbar on mobile should collapse secondary controls
 * behind a compact "Filtros & Opções" toggle.
 */
export function shouldCollapseToolbar({
  groupCount = 0,
  controlCount = 0,
  hasSegmentedControl = false,
  hasSearchOrFilter = false
} = {}) {
  if (groupCount >= 2 && controlCount >= 4) return true;
  if (hasSegmentedControl && hasSearchOrFilter && controlCount >= 3) return true;
  if (controlCount >= 5) return true;
  return false;
}
