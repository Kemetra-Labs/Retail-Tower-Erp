/**
 * RT-1702 (W10 RT-1684 slice II) — the books cutover against real Postgres (every migration incl. 0158 / 0159, the
 * NOBYPASSRLS `app_test` pool, so the FORCE RLS policies decide). Seeds the 015 posting status fixture (tenants A / B,
 * their stores, sales and a pending sale_post and reversal in tenant A's store X).
 *
 * What this proves:
 *   - the read before any batch is `not_started`;
 *   - the submit refuses, writing nothing: a Connector that does not accept the opening kinds, an unmapped product or
 *     store, an unbalanced batch, another tenant's party, a stale concurrency token;
 *   - a balanced submit writes the batch, one `opening_stock` work item per store part and one `opening_ledger`, each
 *     with the canonical hash of its frozen body, and one `books_cutover.batch_submitted` audit row without amounts;
 *     a second submit is 409 `books_cutover_already_posted`;
 *   - the feed: the stock part is offered with its frozen body and the cutover date; the ledger is held until every
 *     stock part posts; store X's sale and reversal are held until store X's opening stock posts and are then offered
 *     past the Connector's cursor; a sale before the cutover date is never offered; a store outside the batch is not
 *     held;
 *   - the status moves submitted -> posting -> posted from the acks;
 *   - RLS: tenant B sees none of tenant A's batch or parts;
 *   - a batch whose stock part is dead-lettered is `failed` with the Connector's code and may be replaced once, by a
 *     batch naming it; the replaced batch's ledger is never offered; the chain admits one replacement per batch.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { createHash } from "node:crypto";

import { runWithTenantContext } from "@data-pulse-2/db";
import { Pool } from "pg";

import { BooksCutoverRefusedError, BooksCutoverService } from "../../src/books-cutover/books-cutover.service";
import type { SubmitBooksCutoverBody } from "../../src/books-cutover/books-cutover.query";
import { OpeningBatchInvalidError } from "../../src/books-cutover/books-cutover.rules";
import { ErpnextPostingService, POSTING_FEED_PAGE_SQL } from "../../src/erp-sync/erpnext-posting/erpnext-posting.service";
import { ErpnextReconciliationService } from "../../src/erp-sync/erpnext-reconciliation/erpnext-reconciliation.service";
import { MembershipRepository } from "../../src/context/membership.repository";
import type { FeedWorkItem } from "../../src/erp-sync/erpnext-posting/posting-work-item.projection";
import { canonicalJson } from "../../src/common/hashing/canonical-json";
import { startPgEnvOrSkip } from "../_helpers/device-module-app";
import { workItemValidator } from "../_helpers/posting-feed-validator";
import { stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import { POST_A_PENDING, POST_A_REVERSAL, seedPostingStatusFixture } from "../catalog/erpnext-posting/__support__/seed-posting-status";
import {
  ACTOR_A,
  ACTOR_B,
  PRODUCT_A_ACTIVE,
  PRODUCT_A_RETIRED,
  PRODUCT_B_ACTIVE,
  STORE_A_X,
  STORE_A_Y,
  STORE_B_X,
  TENANT_A,
  TENANT_B,
} from "../catalog/__support__/isolation-harness";
import { lookInErpnext } from "./__support__/look-in-erpnext";
import { erpReader } from "./__support__/ready-tenant";
import { SALE_A_Y, SALES_SOURCE_SYSTEM } from "../catalog/sales/__support__/seed-sales";

const id = (n: string): string => `0a000000-0000-7000-8000-0000170200${n}`;
const CUSTOMER_A = id("c1");
const CUSTOMER_B = "0b000000-0000-7000-8000-0000170200c2";
const SUPPLIER_A = id("d1");
const SALE_OLD = id("e1");
const POST_OLD = id("e2");
const POST_A_Y = id("e3");
const REG_A = id("f1");
const CUTOVER = "2026-05-01";
const OPENING = ["opening_stock", "opening_ledger"];
const ALL_KINDS = ["sale_post", "reversal", "inventory_count", "transfer_dispatch", "transfer_receive", ...OPENING];

const onContract = workItemValidator();
let env: PgTestEnv | null = null;
let admin: Pool;
const skipped = (): boolean => env === null;
const service = (): BooksCutoverService => new BooksCutoverService(env!.app, erpReader());
const feed = (): ErpnextPostingService => new ErpnextPostingService(env!.app);

function batch(over: Partial<SubmitBooksCutoverBody> = {}): SubmitBooksCutoverBody {
  return {
    expectedBatchId: null,
    cutoverDate: CUTOVER,
    currencyCode: "EGP",
    // 4 x 25 = 100 of stock + 40 receivable - 30 payable = 110 debit; the journal credits capital 110.
    stock: [{ storeId: STORE_A_X, lines: [{ productId: PRODUCT_A_ACTIVE, quantity: "4", unit: "piece", unitCost: "25", zeroCostConfirmed: false }] }],
    receivables: [{ partyId: CUSTOMER_A, legacyInvoiceNumber: "OLD-INV-7", postingDate: "2026-04-10", dueDate: "2026-05-10", outstandingAmount: "40" }],
    payables: [{ partyId: SUPPLIER_A, legacyInvoiceNumber: "OLD-BILL-3", postingDate: "2026-04-11", dueDate: "2026-05-11", outstandingAmount: "30" }],
    journalLines: [{ accountRef: "Capital Stock - RT", debit: "0.00", credit: "110" }],
    accountant: { name: "Licensed Accountant", signedOn: "2026-04-30", fileSha256: "b".repeat(64) },
    ...over,
  };
}

const submit = (body: SubmitBooksCutoverBody) =>
  service().submit({ tenantId: TENANT_A, actorUserId: ACTOR_A, requestId: null, body, now: new Date("2026-12-04T10:00:00Z") });

async function refusal(work: Promise<unknown>): Promise<string> {
  const err = await work.then(
    () => null,
    (e: unknown) => e,
  );
  if (err instanceof BooksCutoverRefusedError) return err.code;
  if (err instanceof OpeningBatchInvalidError) return "validation_error";
  throw new Error(`expected a refusal, got ${String(err)}`);
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const r = await admin.query<{ n: string }>(sql, params);
  return Number(r.rows[0]?.n ?? 0);
}

const openingRows = (): Promise<number> =>
  count(`SELECT count(*)::text AS n FROM erpnext_posting_status WHERE kind IN ('opening_stock', 'opening_ledger')`);

async function connectorKinds(kinds: string[]): Promise<void> {
  await admin.query(`DELETE FROM connector_health WHERE tenant_id = $1`, [TENANT_A]);
  await admin.query(
    `INSERT INTO connector_health (id, tenant_id, connector_registration_id, last_seen_at, accepted_work_item_kinds)
     VALUES (gen_random_uuid(), $1, $2, now(), $3::text[])`,
    [TENANT_A, REG_A, kinds],
  );
}

/** The feed page query itself, under tenant A: which rows the holds let through (no work item is built). */
async function offeredIds(): Promise<string[]> {
  return runWithTenantContext(env!.app, { tenantId: TENANT_A, isPlatformAdmin: false }, async (client) => {
    const r = await client.query<{ id: string }>(POSTING_FEED_PAGE_SQL, [null, 500, false, false, TENANT_A, false]);
    return r.rows.map((x) => x.id);
  });
}

async function openingItems(): Promise<FeedWorkItem[]> {
  const page = await feed().pullPostings<FeedWorkItem>({ tenantId: TENANT_A, since: null, limit: 500 });
  const items = page.items.filter((i) => OPENING.includes(i.kind));
  // What the Connector reads, not only what was frozen: an item outside the contract is refused there, every time.
  for (const item of items) {
    onContract(item);
    expect(onContract.errors ?? []).toEqual([]);
  }
  return items;
}

async function ackPosted(workItemRef: string, doctype: string): Promise<void> {
  await feed().ackOutcome({ tenantId: TENANT_A, workItemRef, outcome: "posted", documentRef: { doctype, name: `${doctype}-1` } });
}

async function seed(): Promise<void> {
  await seedPostingStatusFixture(env!);
  await admin.query(
    `INSERT INTO users (id, email, password_hash) VALUES ($1, 'rt1702-a@fixture.invalid', NULL) ON CONFLICT DO NOTHING`,
    [ACTOR_A],
  );
  await admin.query(
    `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
     VALUES (gen_random_uuid(), $1, $2, 'RT1702-ITEM-A', 'confirmed', 'manual', $3, now())`,
    [TENANT_A, PRODUCT_A_ACTIVE, ACTOR_A],
  );
  await admin.query(
    `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref)
     VALUES (gen_random_uuid(), $1, $2, 'stock', 'RT1702 Stores X - RT')`,
    [TENANT_A, STORE_A_X],
  );
  await admin.query(
    `INSERT INTO payer_account (id, tenant_id, store_id, category, display_name, external_ref, status) VALUES
       ($1, $2, NULL, 'credit_customer', 'Old Customer Co', 'CUST-OLD', 'active'),
       ($3, $4, NULL, 'credit_customer', 'Tenant B Customer', 'CUST-B', 'active')`,
    [CUSTOMER_A, TENANT_A, CUSTOMER_B, TENANT_B],
  );
  await admin.query(
    `INSERT INTO suppliers (id, tenant_id, name, created_by) VALUES ($1, $2, 'Old Supplier Ltd', $3)`,
    [SUPPLIER_A, TENANT_A, ACTOR_A],
  );
  await admin.query(
    `INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by)
     VALUES ($1, $2, 'T', 'erp-rt1702.test', 'pilot', $3)`,
    [REG_A, TENANT_A, ACTOR_A],
  );
  // A sale the day before the cutover (store Y) and a pending sale_post of store Y's sale on the cutover date.
  await admin.query(
    `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date, source_system,
                        external_id, payload_hash, created_by)
     VALUES ($1, $2, $3, 'USD', 5, now(), '2026-04-30', $4, 'sale-A-old', $5, $6)`,
    [SALE_OLD, TENANT_A, STORE_A_Y, SALES_SOURCE_SYSTEM, "c".repeat(64), ACTOR_A],
  );
  await admin.query(
    `INSERT INTO erpnext_posting_status (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system,
                                         external_id, payload_hash, status)
     VALUES ($1, $2, $3, $4, 'sale_post', $4, $5, 'sale-A-old', $6, 'pending'),
            ($7, $2, $3, $8, 'sale_post', $8, $5, 'sale-A-Y', $6, 'pending')`,
    [POST_OLD, TENANT_A, STORE_A_Y, SALE_OLD, SALES_SOURCE_SYSTEM, "c".repeat(64), POST_A_Y, SALE_A_Y],
  );
}

beforeAll(async () => {
  env = await startPgEnvOrSkip("RT-1702 books cutover");
  if (env === null) return;
  admin = new Pool({ connectionString: env.adminUri });
  await seed();
}, 120_000);

afterAll(async () => {
  await admin?.end();
  if (env) await stopPgEnv(env);
});

let batchId = "";

describe("before any batch", () => {
  it("reads not_started, and every row of the tenant is on the feed", async () => {
    if (skipped()) return;
    expect(await service().read(TENANT_A)).toEqual({
      tenantId: TENANT_A,
      status: "not_started",
      cutoverDate: null,
      latestBatchId: null,
      submittedAt: null,
      submittedByUserId: null,
      failureCode: null,
      preCutoverSalesCount: 0,
      stores: [],
      recovery: null,
      wait: null,
    });
    expect(await offeredIds()).toEqual(expect.arrayContaining([POST_A_PENDING, POST_A_REVERSAL, POST_OLD, POST_A_Y]));
  });
});

describe("refusals write nothing", () => {
  it("refuses until the Connector accepts both opening kinds", async () => {
    if (skipped()) return;
    expect(await refusal(submit(batch()))).toBe("opening_connector_not_ready");
    await connectorKinds([...ALL_KINDS.filter((k) => k !== "opening_ledger")]);
    expect(await refusal(submit(batch()))).toBe("opening_connector_not_ready");
    await connectorKinds(ALL_KINDS);
  });

  it("refuses an unmapped product or store, an unbalanced batch, a foreign party and a stale token", async () => {
    if (skipped()) return;
    const line = batch().stock[0]!.lines[0]!;
    expect(await refusal(submit(batch({ stock: [{ storeId: STORE_A_X, lines: [{ ...line, productId: PRODUCT_A_RETIRED }] }] })))).toBe(
      "opening_product_unmapped",
    );
    expect(await refusal(submit(batch({ stock: [{ storeId: STORE_A_Y, lines: [line] }] })))).toBe("opening_store_unmapped");
    expect(await refusal(submit(batch({ journalLines: [{ accountRef: "Capital Stock - RT", debit: "0", credit: "109.99" }] })))).toBe(
      "opening_batch_unbalanced",
    );
    const r = batch().receivables[0]!;
    expect(await refusal(submit(batch({ receivables: [{ ...r, partyId: CUSTOMER_B }] })))).toBe("validation_error");
    expect(await refusal(submit(batch({ payables: [{ ...batch().payables[0]!, partyId: CUSTOMER_A }] })))).toBe("validation_error");
    expect(await refusal(submit(batch({ expectedBatchId: id("99") })))).toBe("books_cutover_changed_concurrently");
    expect(await openingRows()).toBe(0);
    expect(await count(`SELECT count(*)::text AS n FROM books_cutover_batches`)).toBe(0);
  });
});

describe("a balanced submit", () => {
  it("writes the batch, its work items with the canonical hash of their frozen bodies, and one audit row", async () => {
    if (skipped()) return;
    const body = await submit(batch());
    batchId = body.latestBatchId!;
    expect(body).toMatchObject({
      tenantId: TENANT_A,
      status: "submitted",
      cutoverDate: CUTOVER,
      submittedByUserId: ACTOR_A,
      failureCode: null,
      preCutoverSalesCount: 1,
      stores: [{ storeId: STORE_A_X, status: "waiting", heldSalesCount: 2, failureCode: null }],
    });
    const parts = await admin.query<{ kind: string; body: Record<string, unknown>; payload_hash: string; external_id: string; ph: string }>(
      `SELECT p.kind, p.body, p.payload_hash, s.external_id, s.payload_hash AS ph
         FROM books_cutover_parts p JOIN erpnext_posting_status s ON s.id = p.posting_status_id
        WHERE p.batch_id = $1 ORDER BY p.kind DESC`,
      [batchId],
    );
    expect(parts.rows.map((p) => p.kind)).toEqual(["opening_stock", "opening_ledger"]);
    for (const p of parts.rows) {
      expect(p.payload_hash).toBe(createHash("sha256").update(canonicalJson(p.body)).digest("hex"));
      expect(p.ph).toBe(p.payload_hash);
    }
    const [stock, ledger] = parts.rows;
    expect(stock!.external_id).toBe(`opening_stock:${String(stock!.body.partRef)}`);
    expect(stock!.body).toMatchObject({
      batchRef: batchId,
      partIndex: 1,
      partCount: 1,
      storeId: STORE_A_X,
      warehouseRef: "RT1702 Stores X - RT",
      currencyCode: "EGP",
      lines: [{ erpnextItemRef: "RT1702-ITEM-A", quantity: "4", unit: "piece", valuationRate: "25" }],
    });
    expect(ledger!.external_id).toBe(`opening_ledger:${batchId}`);
    expect(ledger!.body).toMatchObject({
      batchRef: batchId,
      stockParts: [stock!.external_id],
      receivables: [{ partyRef: CUSTOMER_A, partyName: "Old Customer Co", legacyInvoiceNumber: "OLD-INV-7", outstandingAmount: "40" }],
      payables: [{ partyRef: SUPPLIER_A, partyName: "Old Supplier Ltd", outstandingAmount: "30" }],
      journalLines: [{ accountRef: "Capital Stock - RT", debit: "0", credit: "110" }],
      accountant: { name: "Licensed Accountant", signedOn: "2026-04-30", fileSha256: "b".repeat(64) },
    });
    const audit = await admin.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events WHERE action = 'books_cutover.batch_submitted' AND tenant_id = $1`,
      [TENANT_A],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]!.metadata).toEqual({
      batch_id: batchId,
      replaces_batch_id: null,
      cutover_date: CUTOVER,
      store_count: 1,
      stock_part_count: 1,
      kept_part_count: 0,
      stock_line_count: 1,
      receivable_count: 1,
      payable_count: 1,
      carried_invoice_count: 0,
      nothing_to_open: false,
      journal_line_count: 1,
      accountant_file_sha256: "b".repeat(64),
      closed_posting_count: 0,
      counted_transfer_ids: [],
    });
  });

  it("allows one live batch: a second submit is 409, with either token", async () => {
    if (skipped()) return;
    expect(await refusal(submit(batch({ expectedBatchId: batchId })))).toBe("books_cutover_already_posted");
    expect(await refusal(submit(batch()))).toBe("books_cutover_changed_concurrently");
  });

  it("is invisible to another tenant (FORCE RLS)", async () => {
    if (skipped()) return;
    const seen = await runWithTenantContext(env!.app, { tenantId: TENANT_B, isPlatformAdmin: false }, async (client) => {
      const r = await client.query<{ n: string }>(
        `SELECT ((SELECT count(*) FROM books_cutover_batches) + (SELECT count(*) FROM books_cutover_parts))::text AS n`,
      );
      return Number(r.rows[0]!.n);
    });
    expect(seen).toBe(0);
    expect((await service().read(TENANT_B)).status).toBe("not_started");
  });
});

describe("the feed holds and releases", () => {
  it("offers the stock part, holds the ledger, store X's sales and the pre-cutover sale; store Y's sale goes", async () => {
    if (skipped()) return;
    const offered = await offeredIds();
    expect(offered).toContain(POST_A_Y);
    expect(offered).not.toEqual(expect.arrayContaining([POST_A_PENDING]));
    expect(offered).not.toContain(POST_A_REVERSAL);
    expect(offered).not.toContain(POST_OLD);
    const items = await openingItems();
    expect(items.map((i) => i.kind)).toEqual(["opening_stock"]);
    expect(items[0]).toMatchObject({ businessDate: CUTOVER, sourceSystem: "retail-tower" });
    expect((items[0] as { openingStock?: { batchRef?: string } }).openingStock?.batchRef).toBe(batchId);
  });

  it("after the stock part posts: store X's sales and the ledger are offered past the cursor; the old sale never", async () => {
    if (skipped()) return;
    const before = await feed().pullPostings<FeedWorkItem>({ tenantId: TENANT_A, since: null, limit: 500 });
    const stock = (await openingItems())[0]!;
    await ackPosted(stock.workItemRef, "Stock Reconciliation");
    expect((await service().read(TENANT_A)).status).toBe("posting");
    const after = await runWithTenantContext(env!.app, { tenantId: TENANT_A, isPlatformAdmin: false }, async (client) => {
      const r = await client.query<{ id: string }>(POSTING_FEED_PAGE_SQL, [before.cursor, 500, false, false, TENANT_A, false]);
      return r.rows.map((x) => x.id);
    });
    expect(after).toEqual(expect.arrayContaining([POST_A_PENDING, POST_A_REVERSAL]));
    expect(after).not.toContain(POST_OLD);
    const ledger = (await openingItems()).find((i) => i.kind === "opening_ledger");
    expect(ledger).toBeDefined();
    expect((ledger as { openingLedger?: { batchRef?: string } }).openingLedger?.batchRef).toBe(batchId);
    expect((await service().read(TENANT_A)).stores).toEqual([
      { storeId: STORE_A_X, status: "posted", heldSalesCount: 0, failureCode: null },
    ]);
  });

  it("is posted once the ledger posts, and stays one batch", async () => {
    if (skipped()) return;
    const ledger = (await openingItems()).find((i) => i.kind === "opening_ledger")!;
    await ackPosted(ledger.workItemRef, "Journal Entry");
    const read = await service().read(TENANT_A);
    expect([read.status, read.latestBatchId, read.failureCode]).toEqual(["posted", batchId, null]);
    expect(await refusal(submit(batch({ expectedBatchId: batchId })))).toBe("books_cutover_already_posted");
    expect(await count(`SELECT count(*)::text AS n FROM books_cutover_batches`)).toBe(1);
  });
});

describe("a failed batch and its replacement (tenant B)", () => {
  const REG_B = "0b000000-0000-7000-8000-0000170200f2";
  const bBatch = (over: Partial<SubmitBooksCutoverBody> = {}): SubmitBooksCutoverBody =>
    batch({
      stock: [{ storeId: STORE_B_X, lines: [{ productId: PRODUCT_B_ACTIVE, quantity: "2", unit: "box", unitCost: "5", zeroCostConfirmed: false }] }],
      receivables: [],
      payables: [],
      journalLines: [{ accountRef: "Capital Stock - B", debit: "0", credit: "10" }],
      ...over,
    });
  const submitB = (body: SubmitBooksCutoverBody) =>
    service().submit({ tenantId: TENANT_B, actorUserId: ACTOR_B, requestId: null, body, now: new Date("2026-12-04T10:00:00Z") });
  const offeredB = (): Promise<FeedWorkItem[]> =>
    feed()
      .pullPostings<FeedWorkItem>({ tenantId: TENANT_B, since: null, limit: 500 })
      .then((p) => p.items.filter((i) => OPENING.includes(i.kind)));
  /** ERPNext lists the opening documents it holds: none. Without it a failed batch is not replaced (RTV-90). */
  const lookB = () => lookInErpnext(env!, TENANT_B, []);
  let first = "";

  beforeAll(async () => {
    if (skipped()) return;
    await admin.query(
      `INSERT INTO users (id, email, password_hash) VALUES ($1, 'rt1702-b@fixture.invalid', NULL) ON CONFLICT DO NOTHING`,
      [ACTOR_B],
    );
    await admin.query(
      `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
       VALUES (gen_random_uuid(), $1, $2, 'RT1702-ITEM-B', 'confirmed', 'manual', $3, now())`,
      [TENANT_B, PRODUCT_B_ACTIVE, ACTOR_B],
    );
    await admin.query(
      `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref)
       VALUES (gen_random_uuid(), $1, $2, 'stock', 'RT1702 Stores BX - RT')`,
      [TENANT_B, STORE_B_X],
    );
    await admin.query(
      `INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by)
       VALUES ($1, $2, 'B', 'erp-rt1702b.test', 'pilot', $3)`,
      [REG_B, TENANT_B, ACTOR_B],
    );
    await admin.query(
      `INSERT INTO connector_health (id, tenant_id, connector_registration_id, last_seen_at, accepted_work_item_kinds)
       VALUES (gen_random_uuid(), $1, $2, now(), $3::text[])`,
      [TENANT_B, REG_B, ALL_KINDS],
    );
  });

  it("is failed with the Connector's code once its stock part is dead-lettered", async () => {
    if (skipped()) return;
    first = (await submitB(bBatch())).latestBatchId!;
    const [stock] = await offeredB();
    expect(stock!.kind).toBe("opening_stock");
    await feed().ackOutcome({
      tenantId: TENANT_B,
      workItemRef: stock!.workItemRef,
      outcome: "permanently_rejected",
      reason: { category: "validation", message: "uom_mismatch: unit 'box' is not in the Connector UOM map" },
    });
    const read = await service().read(TENANT_B);
    expect([read.status, read.failureCode]).toEqual(["failed", "uom_mismatch"]);
    expect(read.stores).toEqual([{ storeId: STORE_B_X, status: "failed", heldSalesCount: 0, failureCode: "uom_mismatch" }]);
    expect(await offeredB()).toEqual([]);
  });

  it("is replaced by a batch naming it, whose parts alone are offered; the chain takes one replacement", async () => {
    if (skipped()) return;
    expect(await refusal(submitB(bBatch()))).toBe("books_cutover_changed_concurrently");
    expect(await refusal(submitB(bBatch({ expectedBatchId: first })))).toBe("opening_look_needed");
    await lookB();
    const second = await submitB(bBatch({ expectedBatchId: first, cutoverDate: "2026-05-02" }));
    expect([second.status, second.cutoverDate]).toEqual(["submitted", "2026-05-02"]);
    expect(second.latestBatchId).not.toBe(first);
    const offered = await offeredB();
    expect(offered.map((i) => i.kind)).toEqual(["opening_stock"]);
    expect((offered[0] as { openingStock?: { batchRef?: string } }).openingStock?.batchRef).toBe(second.latestBatchId);
    const audit = await admin.query<{ metadata: { replaces_batch_id: string | null } }>(
      `SELECT metadata FROM audit_events WHERE action = 'books_cutover.batch_submitted' AND tenant_id = $1 ORDER BY occurred_at`,
      [TENANT_B],
    );
    expect(audit.rows.map((r) => r.metadata.replaces_batch_id)).toEqual([null, first]);
    // The replaced batch's held ledger is closed, so no pending row lingers that the feed will never offer.
    const closed = await admin.query<{ kind: string; status: string; rejection_category: string | null; closed_reason: string | null }>(
      `SELECT s.kind, s.status, s.rejection_category, s.closed_reason FROM books_cutover_parts p
         JOIN erpnext_posting_status s ON s.id = p.posting_status_id WHERE p.batch_id = $1 ORDER BY s.kind`,
      [first],
    );
    expect(closed.rows).toEqual([
      { kind: "opening_ledger", status: "permanently_rejected", rejection_category: "superseded", closed_reason: "superseded" },
      { kind: "opening_stock", status: "permanently_rejected", rejection_category: "validation", closed_reason: "superseded" },
    ]);
    // The 0158 chain indexes: a second replacement of the same batch, or a second first batch, cannot be written.
    for (const replaces of [first, null]) {
      await expect(
        admin.query(
          `INSERT INTO books_cutover_batches (id, tenant_id, cutover_date, currency_code, replaces_batch_id, stock_part_count,
             receivable_count, payable_count, journal_line_count, accountant_name, accountant_signed_on,
             accountant_file_sha256, submitted_by_user_id)
           VALUES (gen_random_uuid(), $1, '2026-05-01', 'EGP', $2, 0, 0, 0, 0, 'X', '2026-05-01', $3, $4)`,
          [TENANT_B, replaces, "d".repeat(64), ACTOR_B],
        ),
      ).rejects.toMatchObject({ code: "23505" });
    }
  });

  it("a rejected stock part of the live batch is re-offered by the operator repair; a superseded part never", async () => {
    if (skipped()) return;
    const repair = (workItemRef: string) =>
      new ErpnextReconciliationService(env!.app, new MembershipRepository(env!.app)).repairPosting({
        tenantId: TENANT_B,
        context: { userId: ACTOR_B, tenantId: TENANT_B, storeId: null, isPlatformAdmin: false, source: "session", storeAccess: { kind: "all" } },
        actorUserId: ACTOR_B,
        workItemRef,
      });
    const [stock] = await offeredB();
    await feed().ackOutcome({
      tenantId: TENANT_B,
      workItemRef: stock!.workItemRef,
      outcome: "permanently_rejected",
      reason: { category: "validation", message: "period_closed: the cutover date is in a closed period" },
    });
    expect((await service().read(TENANT_B)).status).toBe("failed");
    expect((await repair(stock!.workItemRef)).repair.outcome).toBe("eligible_again");
    expect((await offeredB()).map((i) => i.workItemRef)).toEqual([stock!.workItemRef]);
    expect((await service().read(TENANT_B)).status).toBe("submitted");
    const superseded = await admin.query<{ id: string }>(
      `SELECT posting_status_id AS id FROM books_cutover_parts WHERE batch_id = $1 AND kind = 'opening_ledger'`,
      [first],
    );
    expect((await repair(superseded.rows[0]!.id)).repair.outcome).toBe("still_failing");
    // The replaced batch's stock part was rejected (validation) before the replacement, so it keeps its own category;
    // it is still closed for good, because its batch is no longer the live one.
    const replacedStock = await admin.query<{ id: string }>(
      `SELECT posting_status_id AS id FROM books_cutover_parts WHERE batch_id = $1 AND kind = 'opening_stock'`,
      [first],
    );
    expect((await repair(replacedStock.rows[0]!.id)).repair.outcome).toBe("still_failing");
    const after = await admin.query<{ status: string; rejection_category: string }>(
      `SELECT status, rejection_category FROM erpnext_posting_status WHERE id = $1`,
      [replacedStock.rows[0]!.id],
    );
    expect(after.rows).toEqual([{ status: "permanently_rejected", rejection_category: "validation" }]);
  });

  it("a replacement without a store's stock puts every waiting row of that store past the Connector's cursor", async () => {
    if (skipped()) return;
    const held = "0b000000-0000-7000-8000-0000170200e9";
    await admin.query(
      `INSERT INTO erpnext_posting_status (id, tenant_id, store_id, kind, source_ref_id, source_system, external_id,
                                           payload_hash, status)
       VALUES ($1, $2, $3, 'purchase_receipt', $1, 'retail-tower', 'purchase_receipt:rtv31', $4, 'pending')`,
      [held, TENANT_B, STORE_B_X, "c".repeat(64)],
    );
    const pageB = (since: string | null) =>
      runWithTenantContext(env!.app, { tenantId: TENANT_B, isPlatformAdmin: false }, async (client) => {
        const r = await client.query<{ id: string; sequence: string }>(POSTING_FEED_PAGE_SQL, [since, 500, false, false, TENANT_B, false]);
        return r.rows;
      });
    const page = await pageB(null);
    expect(page.map((r) => r.id)).not.toContain(held);
    // The Connector's cursor passes the held row: another row of the page was offered after it.
    const last = await admin.query<{ s: string }>(`SELECT max(sequence)::text AS s FROM erpnext_posting_status`);
    const [stock] = await offeredB();
    await feed().ackOutcome({
      tenantId: TENANT_B,
      workItemRef: stock!.workItemRef,
      outcome: "permanently_rejected",
      reason: { category: "validation", message: "opening_stock_not_first: the item has movements" },
    });
    const live = (await service().read(TENANT_B)).latestBatchId;
    await lookB();
    await submitB(
      bBatch({
        expectedBatchId: live,
        stock: [],
        journalLines: [
          { accountRef: "Cash - B", debit: "10", credit: "0" },
          { accountRef: "Capital Stock - B", debit: "0", credit: "10" },
        ],
      }),
    );
    expect((await pageB(last.rows[0]!.s)).map((r) => r.id)).toContain(held);
  });
});
