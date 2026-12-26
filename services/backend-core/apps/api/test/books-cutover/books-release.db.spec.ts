/**
 * RTV-126: the order in which the documents that waited for a tenant's opening reach ERPNext, against real Postgres (every
 * migration, the NOBYPASSRLS `app_test` pool).
 *
 *   - each kind by its own time, never before what it names; equal times: stock coming in first, then the old order;
 *   - a branch and product the opening did not cover waits for its first stock, also past a retry and a refusal;
 *   - goods moved between branches: the others wait for the departure, then for the arrival;
 *   - two departures never wait for each other; what was released together keeps its order.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { randomUUID } from "node:crypto";

import { releaseWaitingPostings, runWithTenantContext } from "@data-pulse-2/db";
import { Pool } from "pg";

import { BooksCutoverService } from "../../src/books-cutover/books-cutover.service";
import type { MembershipRepository } from "../../src/context/membership.repository";
import { transferErpAdapter } from "../../src/erp-sync/erpnext-posting/transfer-erp.adapter";
import { ShipmentTransfersService, type TransferCaller } from "../../src/inventory/shipment-transfers/shipment-transfers.service";
import { startPgEnvOrSkip } from "../_helpers/device-module-app";
import { stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import { connector, openingBatch, seedOpeningTenant, seedRow, type OpeningTenant, type RowSpec } from "./__support__/opening-tenant";
import { erpReader } from "./__support__/ready-tenant";

const [D2, D3, D4] = ["2026-05-02", "2026-05-03", "2026-05-04"];

let env: PgTestEnv | null = null;
let admin: Pool;
let t: OpeningTenant;
const skipped = (): boolean => env === null;

beforeAll(async () => {
  // Its own server: the bulk seed and release are long transactions, and the change-log horizon other specs read
  // is server-wide.
  env = await startPgEnvOrSkip("RTV-126 release order", { isolated: true });
  if (env !== null) admin = new Pool({ connectionString: env.adminUri });
}, 120_000);
afterAll(async () => {
  await admin?.end();
  if (env) await stopPgEnv(env);
});
beforeEach(async () => {
  if (skipped()) return;
  t = await seedOpeningTenant(admin);
});

const erpnext = () => connector(env!, t.tenantId);
const submit = () =>
  new BooksCutoverService(env!.app, erpReader()).submit({ tenantId: t.tenantId, actorUserId: t.actorId, requestId: null, body: openingBatch(t) });
const row = (spec: RowSpec) => seedRow(admin, t, spec);
/** Post the opening; returns the page the Connector is offered then. */
const open = async (): Promise<string[]> => {
  await submit();
  await erpnext().postOpening();
  return erpnext().page();
};

/** A sale of `product` at a branch on `day`, at `time` UTC. */
async function sale(day: string, product: number, storeId = t.storeId, time = "10:00:00"): Promise<string> {
  const id = await row({ kind: "sale", day, storeId });
  await admin.query(`UPDATE sales SET occurred_at = $2 WHERE id = (SELECT sale_id FROM erpnext_posting_status WHERE id = $1)`, [id, `${day}T${time}Z`]);
  await admin.query(
    `INSERT INTO sale_lines (sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount, unit, tenant_product_ref)
     SELECT sale_id, tenant_id, store_id, 'L', 5, 'EGP', 1, 5, 'kg', $2 FROM erpnext_posting_status WHERE id = $1`,
    [id, t.products[product]],
  );
  return id;
}

/** A receipt of `product` at a branch, recorded at `time` UTC of its day. */
async function receipt(day: string, product: number, storeId = t.storeId, time = "10:00:00"): Promise<string> {
  const id = await row({ kind: "purchase_receipt", day, storeId });
  await admin.query(`UPDATE goods_receipts SET recorded_at = $2 WHERE posting_status_id = $1`, [id, `${day}T${time}Z`]);
  const movement = randomUUID();
  await admin.query(
    `INSERT INTO stock_movements (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, reason,
                                  occurred_at, created_by, stock_location_id, inventory_status)
     VALUES ($1, $2, $3, 'inbound', 1, 'kg', $4, 'rtv126', now(), $5,
             (SELECT id FROM stock_locations WHERE store_id = $3 AND kind = 'primary'), 'sellable')`,
    [movement, t.tenantId, storeId, t.products[product], t.actorId],
  );
  await admin.query(
    `INSERT INTO goods_receipt_lines (id, tenant_id, receipt_id, line_seq, tenant_product_ref, product_name, quantity, stocking_unit,
                                      unit_cost, line_cost, erpnext_item_ref, movement_id)
     SELECT gen_random_uuid(), tenant_id, id, 1, $2, 'P', 1, 'kg', 1, 1, $3, $4 FROM goods_receipts WHERE posting_status_id = $1`,
    [id, t.products[product], `ITEM ${t.products[product]}`, movement],
  );
  return id;
}

/** A refund of a waiting sale at the first branch, at `time` UTC of `day`. */
async function refund(sold: string, day: string, time = "11:00:00"): Promise<string> {
  const saleId = (await admin.query<{ id: string }>(`SELECT sale_id::text AS id FROM erpnext_posting_status WHERE id = $1`, [sold])).rows[0]!.id;
  const [refundRow, refundId] = [randomUUID(), randomUUID()];
  await admin.query(
    `INSERT INTO sale_refunds (id, sale_id, tenant_id, store_id, refunded_at, pos_refund_amount, currency_code, source_system, external_id, payload_hash, created_by)
     VALUES ($1::uuid, $2, $3, $4, $5, 5, 'EGP', 'pos', $1::text, repeat('c', 64), $6)`,
    [refundId, saleId, t.tenantId, t.storeId, `${day}T${time}Z`, t.actorId],
  );
  await admin.query(
    `INSERT INTO erpnext_posting_status (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash)
     VALUES ($1, $2, $3, $4, 'reversal', $5::uuid, 'pos', 'reversal:' || $5::text, repeat('c', 64))`,
    [refundRow, t.tenantId, t.storeId, saleId, refundId],
  );
  return refundRow;
}

/** A stock count of one product at the first branch, cut at noon UTC of `day`. */
async function counted(day: string, product: number): Promise<string> {
  const id = await row({ kind: "count", day });
  await admin.query(`UPDATE erpnext_posting_status SET count_posting_datetime = $2 WHERE id = $1`, [id, `${day}T12:00:00.000000Z`]);
  await admin.query(
    `INSERT INTO count_posting_lines (intent_id, tenant_id, line_seq, tenant_product_ref, erpnext_item_ref, warehouse_ref, counted_quantity, unit)
     VALUES ($1, $2, 1, $3, $4, 'W', 1, 'kg')`,
    [id, t.tenantId, t.products[product], `ITEM ${t.products[product]}`],
  );
  return id;
}

/** A hand write-off of one product at the first branch, at noon UTC of `day` (RTV-32). */
async function writtenOff(day: string, product: number): Promise<string> {
  const [id, movement, at] = [randomUUID(), randomUUID(), `${day}T12:00:00Z`];
  await admin.query(
    `INSERT INTO stock_movements (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, reason,
                                  occurred_at, created_by, stock_location_id, inventory_status)
     VALUES ($1, $2, $3, 'outbound', -1, 'kg', $4, 'rtv32', $5, $6,
             (SELECT id FROM stock_locations WHERE store_id = $3 AND kind = 'primary'), 'sellable')`,
    [movement, t.tenantId, t.storeId, t.products[product], at, t.actorId],
  );
  await admin.query(
    `INSERT INTO erpnext_posting_status (id, tenant_id, store_id, kind, source_ref_id, source_system, external_id, payload_hash)
     VALUES ($1, $2, $3, 'stock_write_off', $4::uuid, 'retail-tower', 'stock_write_off:' || $4::text, repeat('d', 64))`,
    [id, t.tenantId, t.storeId, movement],
  );
  await admin.query(
    `INSERT INTO write_off_postings (intent_id, tenant_id, movement_id, store_id, erpnext_item_ref, erpnext_warehouse_ref,
                                     quantity, unit, business_date, occurred_at)
     VALUES ($1, $2, $3, $4, $5, 'W', 1, 'kg', $6, $7)`,
    [id, t.tenantId, movement, t.storeId, `ITEM ${t.products[product]}`, day, at],
  );
  return id;
}

const retry = (id: string) => erpnext().feed.ackOutcome({ tenantId: t.tenantId, workItemRef: id, outcome: "failed_transient" });

describe("the order", () => {
  it("follows the documents' own times, whatever order they were recorded in", async () => {
    if (skipped()) return;
    const late = await sale(D4, 0);
    const early = await sale(D2, 0);
    const got = await receipt(D3, 0);
    const count = await row({ kind: "count", day: D3 });
    await admin.query(`UPDATE erpnext_posting_status SET count_posting_datetime = $2 WHERE id = $1`, [count, `${D3}T12:00:00.000000Z`]);
    expect(await open()).toEqual([early, got, count, late]);
  });

  it("with equal times sends stock coming in first, then the old order", async () => {
    if (skipped()) return;
    const [first, second] = [await sale(D2, 0), await sale(D2, 0)];
    const got = await receipt(D2, 0);
    expect(await open()).toEqual([got, first, second]);
  });

  it("never sends a document before the one it names", async () => {
    if (skipped()) return;
    // Dated D2, but its sale is dated D3.
    const ret = await row({ kind: "return", day: D2, saleDay: D3 });
    const sold = (
      await admin.query<{ id: string }>(`SELECT sale_id::text AS id FROM erpnext_posting_status WHERE id = $1`, [ret])
    ).rows[0]!.id;
    const saleRow = randomUUID();
    await admin.query(
      `INSERT INTO erpnext_posting_status (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash)
       VALUES ($1, $2, $3, $4::uuid, 'sale_post', $4::uuid, 'pos', 'sale:' || $4::text, repeat('c', 64))`,
      [saleRow, t.tenantId, t.storeId, sold],
    );
    const other = await sale(D2, 0);
    expect(await open()).toEqual([other, saleRow, ret]);
  });

  it("keeps the order when thousands are released, also with every one of them waiting", async () => {
    if (skipped()) return;
    await admin.query(
      `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date, source_system, external_id, payload_hash, created_by)
       SELECT gen_random_uuid(), $1, $2, 'EGP', 5, timestamptz '2026-05-02T00:00:00Z' + make_interval(secs => (50000 - n) / 10), date '2026-05-02',
              'pos', 'bulk' || n, repeat('c', 64), $3 FROM generate_series(1, 50000) n`,
      [t.tenantId, t.storeId, t.actorId],
    );
    await admin.query(
      `INSERT INTO erpnext_posting_status (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash)
       SELECT gen_random_uuid(), tenant_id, store_id, id, 'sale_post', id, 'pos', 'sale:' || id, repeat('c', 64)
         FROM sales WHERE tenant_id = $1 ORDER BY external_id`,
      [t.tenantId],
    );
    await admin.query(
      `INSERT INTO sale_lines (sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount, unit, tenant_product_ref)
       SELECT id, tenant_id, store_id, 'L', 5, 'EGP', 1, 5, 'kg', $2 FROM sales WHERE tenant_id = $1`,
      [t.tenantId, t.products[1]],
    );
    await receipt(D4, 1);
    const started = Date.now();
    await runWithTenantContext(env!.app, { tenantId: t.tenantId, isPlatformAdmin: false }, (c) => releaseWaitingPostings(c, t.tenantId));
    const took = Date.now() - started;
    process.stdout.write(`RTV-126 release of 50,001 rows: ${took} ms\n`);
    // The worst case: all 50,000 wait. Alone it takes 4.5 to 5 s on 4 CPUs; the bound here leaves room for a loaded
    // runner. `books-opening.db.spec.ts` holds the 5 s bound for a backlog that does not wait.
    expect(took).toBeLessThan(10_000);
    const wrong = await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM (SELECT s.occurred_at, lag(s.occurred_at) OVER (ORDER BY p.sequence) AS before
          FROM erpnext_posting_status p JOIN sales s ON s.id = p.sale_id WHERE p.tenant_id = $1) x WHERE x.before > x.occurred_at`,
      [t.tenantId],
    );
    expect(wrong.rows[0]!.n).toBe(0);
    const waits = await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM erpnext_posting_waits WHERE tenant_id = $1`, [t.tenantId]);
    expect(waits.rows[0]!.n).toBe(50000);
  }, 600_000);
});

describe("a product's first stock at a branch", () => {
  it("is waited for where the opening did not cover it, and released in order, past the cursor", async () => {
    if (skipped()) return;
    const sold = await sale(D2, 1);
    const later = await sale(D4, 1);
    const covered = await sale(D2, 0);
    const got = await receipt(D3, 1);
    expect(await open()).toEqual([covered, got]);
    const cursor = (await admin.query<{ s: string }>(`SELECT max(sequence)::text AS s FROM erpnext_posting_status WHERE tenant_id = $1`, [t.tenantId])).rows[0]!.s;
    await erpnext().post(got);
    expect(await erpnext().page(cursor)).toEqual([sold, later]);
  });

  it("is still waited for after a retry, and no longer after a refusal", async () => {
    if (skipped()) return;
    const sold = await sale(D2, 1);
    const got = await receipt(D3, 1);
    expect(await open()).toEqual([got]);
    await retry(got);
    expect(await erpnext().page()).toEqual([got]);
    await erpnext().refuse(got);
    expect(await erpnext().page()).toEqual([sold]);
  });

  it("holds a refund with its waiting sale", async () => {
    if (skipped()) return;
    const sold = await sale(D2, 1);
    const refundRow = await refund(sold, D2);
    const got = await receipt(D3, 1);
    expect(await open()).toEqual([got]);
    await erpnext().post(got);
    expect(await erpnext().page()).toEqual([sold]);
    await erpnext().post(sold);
    expect(await erpnext().page()).toEqual([refundRow]);
  });
});

describe("a hand write-off (RTV-32)", () => {
  it("waits for the first stock of its product, and goes by its own time", async () => {
    if (skipped()) return;
    const lost = await writtenOff(D2, 1);
    const sold = await sale(D4, 0);
    const got = await receipt(D3, 1);
    expect(await open()).toEqual([got, sold]);
    await erpnext().post(got);
    // Released, it takes a new place past what was already offered, as a waiting sale does.
    expect(await erpnext().page()).toEqual([sold, lost]);
  });
});

describe("a stock count", () => {
  it("waits for an earlier sale that waits, also one of a product it did not count", async () => {
    if (skipped()) return;
    const sold = await sale(D2, 0);
    await admin.query(
      `INSERT INTO sale_lines (sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount, unit, tenant_product_ref)
       SELECT sale_id, tenant_id, store_id, 'L', 5, 'EGP', 1, 5, 'kg', $2 FROM erpnext_posting_status WHERE id = $1`,
      [sold, t.products[1]],
    );
    const count = await counted(D3, 0);
    const got = await receipt(D4, 1);
    expect(await open()).toEqual([got]);
    await erpnext().post(got);
    expect(await erpnext().page()).toEqual([sold]);
    await erpnext().post(sold);
    expect(await erpnext().page()).toEqual([count]);
  });

  it("waits for the refund of a sale that waits, and not for a later one", async () => {
    if (skipped()) return;
    const got = await receipt(D2, 1);
    const sold = await sale(D2, 1, t.storeId, "11:00:00");
    const back = await refund(sold, D3);
    const count = await counted(D4, 1);
    const early = await counted(D2, 0);
    expect(await open()).toEqual([got, early]);
    await erpnext().post(got);
    await erpnext().post(sold);
    expect(await erpnext().page()).toEqual([early, back]);
    await erpnext().post(back);
    expect(await erpnext().page()).toEqual([early, count]);
  });

  it("waits for an earlier count of the same product that is held", async () => {
    if (skipped()) return;
    const sold = await sale(D2, 1);
    const first = await counted(D3, 1);
    const second = await counted(D4, 1);
    const got = await receipt(D4, 1, t.storeId, "13:00:00");
    expect(await open()).toEqual([got]);
    await erpnext().post(got);
    expect(await erpnext().page()).toEqual([sold]);
    await erpnext().post(sold);
    expect(await erpnext().page()).toEqual([first]);
    await erpnext().feed.ackOutcome({ tenantId: t.tenantId, workItemRef: first, outcome: "verified_noop", lines: [{ lineSeq: 1, result: "verified_noop", verifiedQtyAfter: "1", refusal: null }] });
    expect(await erpnext().page()).toEqual([second]);
  });

  it("does not wait for a credit sale, which the feed may hold for good", async () => {
    if (skipped()) return;
    const got = await receipt(D2, 1);
    const sold = await sale(D2, 1, t.storeId, "11:00:00");
    await admin.query(`UPDATE sales SET responsibility_count = 1 WHERE id = (SELECT sale_id FROM erpnext_posting_status WHERE id = $1)`, [sold]);
    await refund(sold, D3);
    const count = await counted(D4, 1);
    expect(await open()).toEqual([got]);
    await erpnext().post(got);
    // The sale waited and is now held by the feed; the count goes.
    expect(await erpnext().page()).toEqual([count]);
  });
});

describe("goods moved between branches", () => {
  const owner = (): TransferCaller => ({
    tenantId: t.tenantId,
    userId: t.actorId,
    context: { userId: t.actorId, tenantId: t.tenantId, storeId: null, isPlatformAdmin: false, source: "session", storeAccess: { kind: "all" } },
  });
  const memberships = {
    findRoleCodeForUserInTenant: async () => "owner",
    findActiveMembership: async (userId: string) => ({ membershipId: userId, storeAccessKind: "all" }),
  } as unknown as MembershipRepository;
  const transfers = () => new ShipmentTransfersService(env!.app, memberships, transferErpAdapter);
  beforeEach(async () => {
    if (skipped()) return;
    await admin.query(`INSERT INTO tenant_inventory_settings (tenant_id, shipment_transfers_enabled, updated_by) VALUES ($1, true, $2)`, [t.tenantId, t.actorId]);
  });

  /** A Transfer of `product` from one branch to the other, dispatched on `day` and, with `receivedOn`, received. */
  async function moved(product: number, from: string, to: string, day: string, receivedOn: string): Promise<string> {
    const created = await transfers().create(owner(), {
      sourceStoreId: from,
      destinationStoreId: to,
      reason: null,
      lines: [{ tenantProductRef: t.products[product]!, quantity: "1", stockingUnit: "kg", trackingIdentityId: null }],
    });
    await transfers().approve(owner(), created.id, new Date("2099-01-01T00:00:00Z"));
    const sent = await transfers().dispatch(owner(), created.id, null);
    await admin.query(
      `UPDATE transfer_postings SET business_date = $2::date, posting_datetime = $2 || 'T10:00:00.000000Z' WHERE transfer_id = $1`,
      [sent.id, day],
    );
    await admin.query(`UPDATE shipment_transfers SET dispatched_at = $2 WHERE id = $1`, [sent.id, `${day}T10:00:00Z`]);
    const { receipt: got } = await transfers().receive(owner(), sent.id, {
      lines: [{ transferLineId: sent.lines[0]!.id, quantity: "1", disposition: "sellable", stockLocationId: null }],
      note: null,
    });
    await admin.query(`UPDATE shipment_transfer_receipts SET received_at = $2 WHERE id = $1`, [got.id, `${receivedOn}T12:00:00Z`]);
    return (await admin.query<{ id: string }>(`SELECT intent_id AS id FROM transfer_postings WHERE transfer_id = $1 AND receipt_id IS NULL`, [sent.id])).rows[0]!.id;
  }
  const arrivalAt = async (storeId: string): Promise<string> =>
    (
      await admin.query<{ id: string }>(`SELECT id FROM erpnext_posting_status WHERE store_id = $1 AND kind = 'transfer_receive'`, [storeId])
    ).rows[0]!.id;

  it("makes a sale at the other branch wait for the departure, then for the arrival", async () => {
    if (skipped()) return;
    const sold = await sale(D4, 1, t.storeB);
    const got = await receipt(D2, 1);
    const left = await moved(1, t.storeId, t.storeB, D3, D3);
    // The departure waits for the receipt at its own branch.
    expect(await open()).toEqual([got]);
    await erpnext().post(got);
    expect(await erpnext().page()).toEqual([left]);
    await erpnext().post(left);
    const arrival = await arrivalAt(t.storeB);
    expect(await erpnext().page()).toEqual([arrival]);
    await erpnext().post(arrival);
    expect(await erpnext().page()).toEqual([sold]);
  });

  it("does not let two departures wait for each other", async () => {
    if (skipped()) return;
    // Neither branch has a receipt: each departure's only source is the other one.
    const there = await moved(1, t.storeId, t.storeB, D2, D3);
    const back = await moved(1, t.storeB, t.storeId, D2, D3);
    expect((await open()).sort()).toEqual([there, back].sort());
  });
});
