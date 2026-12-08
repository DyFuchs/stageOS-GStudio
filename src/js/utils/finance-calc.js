/**
 * STAGE//OS — Pure Financial, Ticketing & Break-even Calculation Engine
 *
 * Decoupled from DOM rendering so financial KPIs, ticketing totals, margin,
 * and break-even projections are deterministic, reusable, and 100% unit-testable.
 */

export function computeTicketingSummary(ticketing = {}) {
  const lots = Array.isArray(ticketing?.lots) ? ticketing.lots : [];
  let totalCapacity = 0;
  let totalSold = 0;
  let grossRevenue = 0;
  let totalFees = 0;

  for (const lot of lots) {
    if (!lot) continue;
    const qty = Math.max(0, Number(lot.qty ?? lot.quantity ?? 0) || 0);
    const sold = Math.max(0, Number(lot.sold ?? 0) || 0);
    const price = Math.max(0, Number(lot.price ?? 0) || 0);
    const feePct = Math.max(0, Number(lot.feePct ?? ticketing?.platformFeePct ?? 0) || 0);
    const rev = Number.isFinite(Number(lot.revenue)) && Number(lot.revenue) > 0
      ? Number(lot.revenue)
      : sold * price;
    totalCapacity += qty;
    totalSold += sold;
    grossRevenue += rev;
    totalFees += rev * (feePct / 100);
  }

  const netRevenue = Math.max(0, grossRevenue - totalFees);
  const avgTicketPrice = totalSold > 0 ? grossRevenue / totalSold : (
    lots.length > 0
      ? lots.reduce((s, l) => s + (Number(l.price) || 0), 0) / lots.length
      : 0
  );
  const sellThroughPct = totalCapacity > 0 ? Math.min(100, (totalSold / totalCapacity) * 100) : 0;

  return {
    lotCount: lots.length,
    totalCapacity,
    totalSold,
    grossRevenue,
    totalFees,
    netRevenue,
    avgTicketPrice,
    sellThroughPct
  };
}

export function computeLedgerSummary(ledger = [], ticketing = null) {
  const rows = Array.isArray(ledger) ? ledger : [];
  let income = 0;
  let expense = 0;
  let plannedIncome = 0;
  let plannedExpense = 0;
  let reimbursementsPending = 0;

  for (const r of rows) {
    if (!r) continue;
    const val = Math.abs(Number(r.value ?? r.amount ?? 0) || 0);
    const isIncome = r.type === "income" || r.type === "entrada" || r.kind === "income";
    const status = String(r.status || "").toLowerCase();
    const isPaid = status === "pago" || status === "paid" || status === "recebido" || status === "realizado";

    if (isIncome) {
      income += val;
      if (!isPaid) plannedIncome += val;
    } else {
      expense += val;
      if (!isPaid) plannedExpense += val;
    }

    if (r.reimbursement && !r.reimbursed && status !== "reembolsado") {
      reimbursementsPending += val;
    }
  }

  const ticketSummary = ticketing ? computeTicketingSummary(ticketing) : null;
  const balance = income - expense;
  const marginPct = income > 0 ? (balance / income) * 100 : 0;

  return {
    count: rows.length,
    income,
    expense,
    balance,
    marginPct,
    plannedIncome,
    plannedExpense,
    reimbursementsPending,
    tickets: ticketSummary
  };
}

export function computeBreakEvenScenario({
  fixedCosts = 0,
  variableCostPerAttendee = 0,
  avgTicketPrice = 0,
  extraRevenuePerAttendee = 0,
  baseCapacity = 1000,
  projectedOccupancyPct = 100
} = {}) {
  const fixed = Math.max(0, Number(fixedCosts) || 0);
  const varCost = Math.max(0, Number(variableCostPerAttendee) || 0);
  const ticket = Math.max(0, Number(avgTicketPrice) || 0);
  const extraRev = Math.max(0, Number(extraRevenuePerAttendee) || 0);
  const capacity = Math.max(1, Math.round(Number(baseCapacity) || 1000));
  const occPct = Math.max(0, Math.min(200, Number(projectedOccupancyPct) || 0));

  const revenuePerPerson = ticket + extraRev;
  const contributionMargin = revenuePerPerson - varCost;

  const breakEvenAttendees = contributionMargin > 0
    ? Math.ceil(fixed / contributionMargin)
    : Infinity;

  const breakEvenOccupancyPct = Number.isFinite(breakEvenAttendees)
    ? (breakEvenAttendees / capacity) * 100
    : Infinity;

  const projectedAttendees = Math.round(capacity * (occPct / 100));
  const projectedRevenue = projectedAttendees * revenuePerPerson;
  const projectedTotalCost = fixed + projectedAttendees * varCost;
  const projectedProfit = projectedRevenue - projectedTotalCost;
  const projectedRoiPct = projectedTotalCost > 0
    ? (projectedProfit / projectedTotalCost) * 100
    : 0;

  return {
    capacity,
    projectedOccupancyPct: occPct,
    projectedAttendees,
    contributionMargin,
    breakEvenAttendees,
    breakEvenOccupancyPct,
    projectedRevenue,
    projectedTotalCost,
    projectedProfit,
    projectedRoiPct,
    viable: Number.isFinite(breakEvenAttendees) && breakEvenAttendees <= capacity
  };
}
