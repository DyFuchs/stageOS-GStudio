/**
 * Pure UI geometry & simulation helpers for STAGE//OS.
 * Decoupled from DOM so logic can be verified directly with node:test.
 */

export function clamp(val, min, max) {
  if (max < min) return min;
  return Math.max(min, Math.min(max, val));
}

/**
 * Computes Break-Even & Scenario Simulation metrics.
 *
 * @param {object} params
 * @param {number} params.baseCapacity - Total ticket capacity (editable by user)
 * @param {number} params.occupancyPct - Simulated occupancy percentage (0..100)
 * @param {number} params.avgPrice     - Average gross ticket price
 * @param {number} params.totalCosts   - Total event costs (positive number)
 * @param {number} params.feeRate      - Platform/ticketing fee rate (0..0.95)
 */
export function calculateBreakEvenMetrics({
  baseCapacity = 200,
  occupancyPct = 75,
  avgPrice = 50,
  totalCosts = 0,
  feeRate = 0.08
} = {}) {
  const safeCap = Math.max(1, Math.round(Number(baseCapacity) || 0) || 1);
  const safeOcc = clamp(Number.isFinite(Number(occupancyPct)) ? Number(occupancyPct) : 75, 0, 100);
  const safePrice = Math.max(0, Number(avgPrice) || 0);
  const safeCosts = Math.max(0, Number(totalCosts) || 0);
  const safeFee = clamp(Number.isFinite(Number(feeRate)) ? Number(feeRate) : 0, 0, 0.95);

  const simTickets = Math.round(safeCap * (safeOcc / 100));
  const simGross = simTickets * safePrice;
  const simNet = simGross * (1 - safeFee);
  const simProfit = simNet - safeCosts;

  const netPerTicket = Math.max(0.01, safePrice * (1 - safeFee));
  const breakEvenTickets = safeCosts > 0 ? Math.ceil(safeCosts / netPerTicket) : 0;
  const breakEvenPct = safeCap > 0 ? Math.min(999, Math.round((breakEvenTickets / safeCap) * 100)) : 0;
  const breakEvenMarkerPct = clamp((breakEvenTickets / safeCap) * 100, 0, 100);
  const isProfitable = simProfit >= 0;

  return {
    baseCapacity: safeCap,
    occupancyPct: safeOcc,
    simTickets,
    simGross,
    simNet,
    simProfit,
    netPerTicket,
    breakEvenTickets,
    breakEvenPct,
    breakEvenMarkerPct,
    isProfitable
  };
}

/**
 * Computes viewport-safe fixed coordinates for the Acesso Rápido popover (#hubMenu)
 * relative to the floating orb bounding rect.
 *
 * Adapts smoothly across all 4 quadrants:
 * - Horizontal: opens to the right of the orb when the orb is on the left half or has room on the right,
 *   and to the left when on the right half — always clamped strictly inside the viewport.
 * - Vertical: aligns top edge with orb in the upper half (expanding down),
 *   and bottom edge with orb in the lower half (expanding up) — always clamped inside the viewport.
 */
export function computeHubMenuPosition({
  orbRect,
  menuWidth = 300,
  menuHeight = 420,
  viewportWidth = 1440,
  viewportHeight = 900,
  gap = 10,
  margin = 12
}) {
  const vw = Math.max(240, Number(viewportWidth) || 1440);
  const vh = Math.max(240, Number(viewportHeight) || 900);
  const m = Math.max(4, Number(margin) || 12);
  const g = Math.max(4, Number(gap) || 10);

  const maxAllowedW = Math.max(220, vw - m * 2);
  const maxAllowedH = Math.max(180, vh - m * 2);
  const effW = Math.min(Math.max(220, Number(menuWidth) || 300), maxAllowedW);
  const effH = Math.min(Math.max(120, Number(menuHeight) || 360), maxAllowedH);

  const orbLeft = Number(orbRect?.left ?? (vw - 76));
  const orbTop = Number(orbRect?.top ?? (vh - 76));
  const orbW = Number(orbRect?.width ?? 52);
  const orbH = Number(orbRect?.height ?? 52);
  const orbRight = Number(orbRect?.right ?? (orbLeft + orbW));
  const orbBottom = Number(orbRect?.bottom ?? (orbTop + orbH));

  const orbCenterX = orbLeft + orbW / 2;
  const orbCenterY = orbTop + orbH / 2;

  const spaceRight = vw - orbRight - g - m;
  const spaceLeft = orbLeft - g - m;

  let side;
  if (orbCenterX < vw / 2) {
    side = spaceRight >= effW || spaceRight >= spaceLeft ? "right" : "left";
  } else {
    side = spaceLeft >= effW || spaceLeft >= spaceRight ? "left" : "right";
  }

  let rawLeft = side === "right" ? orbRight + g : orbLeft - g - effW;

  // If neither horizontal side fits without overlapping orb on tiny viewports, center/clamp safely
  const clampedLeft = Math.round(clamp(rawLeft, m, Math.max(m, vw - effW - m)));

  let vAlign;
  let rawTop;
  if (orbCenterY < vh / 2) {
    vAlign = "top";
    rawTop = orbTop;
  } else {
    vAlign = "bottom";
    rawTop = orbBottom - effH;
  }

  // If menu had to overlap the orb horizontally on a narrow viewport, shift above or below the orb
  const overlapsOrbX = clampedLeft < orbRight && (clampedLeft + effW) > orbLeft;
  if (overlapsOrbX) {
    const spaceBelow = vh - orbBottom - g - m;
    const spaceAbove = orbTop - g - m;
    if (spaceBelow >= effH || spaceBelow >= spaceAbove) {
      vAlign = "top";
      rawTop = orbBottom + g;
    } else {
      vAlign = "bottom";
      rawTop = orbTop - g - effH;
    }
  }

  const clampedTop = Math.round(clamp(rawTop, m, Math.max(m, vh - effH - m)));

  return {
    left: clampedLeft,
    top: clampedTop,
    maxHeight: Math.round(maxAllowedH),
    maxWidth: Math.round(maxAllowedW),
    side,
    vAlign,
    placement: `${side}-${vAlign}`
  };
}
