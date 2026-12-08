import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeLotKey,
  extractLotAndPromoter,
  resolveDealSoldCount,
  mergeDeduplicatedLots,
  backfillLotSalesFromOrders,
  normalizeShotgunEvent,
  parseShotgunSpreadsheet,
  applyShotgunImportToProject,
  normalizeFinanceLots,
  normalizeFinancePromoters
} from "./shotgun.js";

test("resolveDealSoldCount infers sold from quantity minus leftTicketsCount when sold is missing or 0", () => {
  const res1 = resolveDealSoldCount({ quantity: 200, leftTicketsCount: 45 });
  assert.equal(res1.sold, 155);
  assert.equal(res1.capacity, 200);
  assert.equal(res1.left, 45);

  const res2 = resolveDealSoldCount({ quantity: 100, sold: 0, remaining: 22 });
  assert.equal(res2.sold, 78);

  const res3 = resolveDealSoldCount({ quantity: 120, sold_tickets_count: 95, left_tickets_count: 25 });
  assert.equal(res3.sold, 95);
});

test("extractLotAndPromoter separates embedded promoter labels cleanly", () => {
  assert.deepEqual(extractLotAndPromoter("1º Lote - Promoter João"), {
    lotTitle: "1º Lote",
    promoterName: "João"
  });
  assert.deepEqual(extractLotAndPromoter("1º Lote (Promo Maria)"), {
    lotTitle: "1º Lote",
    promoterName: "Maria"
  });
  assert.deepEqual(extractLotAndPromoter("Promoter Ana - 2º Lote"), {
    lotTitle: "2º Lote",
    promoterName: "Ana"
  });
  assert.deepEqual(extractLotAndPromoter("Pista VIP | Comissário Carlos"), {
    lotTitle: "Pista VIP",
    promoterName: "Carlos"
  });
  assert.deepEqual(extractLotAndPromoter("1º Lote - Lucas Silva", "Lucas Silva"), {
    lotTitle: "1º Lote",
    promoterName: "Lucas Silva"
  });
});

test("normalizeLotKey and mergeDeduplicatedLots consolidate accent/ordinal/promoter duplicates", () => {
  assert.equal(normalizeLotKey("1º Lote"), normalizeLotKey("1o LOTE "));
  const merged = mergeDeduplicatedLots([
    { id: "d1", title: "1º Lote", sold: 40, capacity: 100, price: 60 },
    { id: "d2", title: "1o LOTE ", sold: 25, capacity: 50, price: 60, promoterName: "João" },
    { id: "d3", title: "2º Lote", sold: 30, capacity: 100, price: 80 }
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].sold, 65);
  assert.equal(merged[0].capacity, 150);
  assert.equal(merged[0].price, 60);
  assert.equal(merged[1].sold, 30);
});

test("normalizeShotgunEvent fixes 0-sold deals via leftTicketsCount and separates promoters", () => {
  const ev = normalizeShotgunEvent({
    id: 999,
    name: "STAGE NIGHT",
    startTime: "2026-12-20T22:00:00Z",
    deals: [
      { id: 1, name: "1º Lote", price: 50, quantity: 100, left_tickets_count: 10 },
      { id: 2, name: "1º Lote - Promoter Bia", price: 50, quantity: 40, left_tickets_count: 5 },
      { id: 3, name: "VIP Backstage (Promo Rafa)", price: 120, soldTicketsCount: 18, quantity: 30 }
    ]
  });

  assert.equal(ev.deals.length, 2);
  const lote1 = ev.deals.find(d => normalizeLotKey(d.title) === "1 lote");
  assert.equal(lote1.sold, 125); // 90 + 35
  assert.equal(ev.sold, 143); // 125 + 18
  assert.equal(ev.promoters.length, 2);
  assert.equal(ev.promoters.find(p => p.name === "Bia")?.sold, 35);
  assert.equal(ev.promoters.find(p => p.name === "Rafa")?.sold, 18);
});

test("parseShotgunSpreadsheet prevents Ticket ID from hijacking Deal Title, respects Quantity, and separates promoters", () => {
  const csv = [
    "Ticket ID,Order ID,Deal Title,Quantity,Buyer Name,Email,Price,Fee,Status,Promoter,Order Date",
    "TKT-001,ORD-1,1º Lote - Promoter João,2,Alice,alice@test.com,120.00,12.00,valid,João,2026-12-01",
    "TKT-002,ORD-2,1o Lote,1,Bruno,bruno@test.com,60.00,6.00,valid,,2026-12-02",
    "TKT-003,ORD-3,1º Lote (Promo Maria),3,Carla,carla@test.com,180.00,18.00,valid,,2026-12-03",
    "TKT-004,ORD-4,1º Lote,1,Cancelado,c@test.com,60.00,6.00,refunded,,2026-12-03"
  ].join("\n");

  const parsed = parseShotgunSpreadsheet("vendas.csv", csv);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.lots.length, 1);
  assert.equal(parsed.lots[0].title, "1o Lote".length < "1º Lote".length ? "1o Lote" : "1º Lote");
  assert.equal(parsed.lots[0].sold, 6); // 2 + 1 + 3 (refunded ignored)
  assert.equal(parsed.lots[0].price, 60);
  assert.equal(parsed.promoters.length, 2);
  assert.equal(parsed.promoters.find(p => p.name === "João")?.sold, 2);
  assert.equal(parsed.promoters.find(p => p.name === "Maria")?.sold, 3);
});

test("backfillLotSalesFromOrders populates 0-sold API lots from order rows", () => {
  const lots = [{ id: "SG-1", title: "1º Lote", sold: 0, capacity: 100, price: 50 }];
  const orders = [
    { deal_title: "1º Lote - Promoter Bia", quantity: 2, price: 50, status: "valid" },
    { deal_title: "1o Lote", quantity: 1, price: 50, status: "valid" },
    { deal_title: "1º Lote", quantity: 1, price: 50, status: "refunded" }
  ];
  const updated = backfillLotSalesFromOrders(lots, orders);
  assert.equal(updated.length, 1);
  assert.equal(updated[0].sold, 3);
});

test("applyShotgunImportToProject deduplicates against existing project lots and adds promoters", () => {
  const project = {
    finance: {
      lots: [{ id: "L1", title: "1º Lote", sold: 10, price: 50, capacity: 100 }],
      promoters: [],
      ledger: [],
      workbooks: []
    },
    crm: []
  };
  const sm = applyShotgunImportToProject(project, {
    lots: [
      { id: "SG-L1", title: "1o lote ", sold: 45, price: 55, capacity: 100 },
      { id: "SG-L2", title: "2º Lote", sold: 20, price: 75, capacity: 100 }
    ],
    promoters: [{ name: "João", sold: 15, ticketValue: 55 }],
    ledgerEntries: [],
    contacts: []
  });
  assert.equal(project.finance.lots.length, 2);
  assert.equal(project.finance.lots[0].sold, 45);
  assert.equal(project.finance.promoters.length, 1);
  assert.equal(project.finance.promoters[0].name, "João");
  assert.equal(project.finance.promoters[0].tickets, 15);
  assert.equal(project.finance.promoters[0].gross, 825);
  assert.equal(project.finance.promoters[0].rate, 10);
  assert.equal(project.finance.promoters[0].active, true);
  assert.equal(sm.lotsUpdated, 1);
  assert.equal(sm.lotsAdded, 1);
  assert.equal(sm.promotersAdded, 1);
});

test("normalizeFinanceLots fixes numeric, missing, and duplicate lot IDs so delete/edit always match", () => {
  const fixed = normalizeFinanceLots([
    { id: 12345, title: "Lote Numérico", sold: 10, price: 50 },
    { title: "Sem ID", sold: 5, price: 80 },
    { id: "DUP", title: "Lote A", sold: 1, price: 40 },
    { id: "DUP", title: "Lote B", sold: 2, price: 60 }
  ]);
  assert.equal(fixed.length, 4);
  assert.equal(typeof fixed[0].id, "string");
  assert.equal(fixed[0].id, "12345");
  assert.ok(fixed[1].id.length > 0);
  assert.notEqual(fixed[2].id, fixed[3].id);
});

test("normalizeFinancePromoters migrates legacy sold/ticketValue/commissionPct fields to finance UI schema", () => {
  const fixed = normalizeFinancePromoters([
    { id: 99, name: "Bia", sold: 12, ticketValue: 60, commissionPct: 15 }
  ]);
  assert.equal(fixed[0].id, "99");
  assert.equal(fixed[0].active, true);
  assert.equal(fixed[0].tickets, 12);
  assert.equal(fixed[0].gross, 720);
  assert.equal(fixed[0].rate, 15);
  assert.equal(fixed[0].utm, "bia");
});

test("applyShotgunImportToProject replaceExistingLots cleanly overwrites old lots", () => {
  const project = {
    finance: {
      lots: [
        { id: "OLD1", title: "Lote Antigo Bagunçado", sold: 0, price: 50 },
        { id: "OLD2", title: "Outro Antigo", sold: 0, price: 60 }
      ],
      promoters: [],
      ledger: [],
      workbooks: []
    },
    crm: []
  };
  applyShotgunImportToProject(
    project,
    { lots: [{ id: "SG-1", title: "1º Lote", sold: 80, price: 70, capacity: 100 }] },
    { replaceExistingLots: true }
  );
  assert.equal(project.finance.lots.length, 1);
  assert.equal(project.finance.lots[0].title, "1º Lote");
  assert.equal(project.finance.lots[0].sold, 80);
});
