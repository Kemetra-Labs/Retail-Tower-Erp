/**
 * RTV-90 — recovering a failed opening batch, against real Postgres (every migration, the NOBYPASSRLS pool). A fresh
 * tenant per test: two stores, three products, one Connector.
 *
 * What this proves:
 *   - a failed batch is replaced only after ERPNext listed its opening documents, asked for after the last change, by
 *     the tenant's only Connector; an unsettled document of any batch stops it;
 *   - a posted part that ERPNext still holds is kept: the new batch lists it, does not offer it again, and offers only
 *     the rest and its own ledger; it stays kept through a second replacement;
 *   - a kept line that changed, another date and a product that leads elsewhere are 409 with what differs, and nothing
 *     is written; a posted part ERPNext lost is sent again;
 *   - a store whose part was kept is not held by the new batch; the store that failed is;
 *   - the operator offers a `reconciliation_required` part again, never one of a replaced batch.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { randomUUID } from "node:crypto";

import { runWithTenantContext } from "@data-pulse-2/db";
import { Pool } from "pg";

import type { SubmitBooksCutoverBody } from "../../src/books-cutover/books-cutover.query";
import { BooksCutoverRefusedError, BooksCutoverService, type BooksCutoverBody } from "../../src/books-cutover/books-cutover.service";
import { MembershipRepository } from "../../src/context/membership.repository";
import type { OpeningDocument } from "../../src/erp-sync";
import { ErpnextPostingService, POSTING_FEED_PAGE_SQL } from "../../src/erp-sync/erpnext-posting/erpnext-posting.service";
import type { FeedWorkItem } from "../../src/erp-sync/erpnext-posting/posting-work-item.projection";
import { ErpnextReconciliationService } from "../../src/erp-sync/erpnext-reconciliation/erpnext-reconciliation.service";
import { startPgEnvOrSkip } from "../_helpers/device-module-app";
import { workItemValidator } from "../_helpers/posting-feed-validator";
import { stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import { askErpnext, lookInErpnext } from "./__support__/look-in-erpnext";
import { erpReader, seedReadyTenant, type ReadyTenant } from "./__support__/ready-tenant";

type Stock = SubmitBooksCutoverBody["stock"];
type OpeningItem = FeedWorkItem & {
  readonly openingStock?: { partRef: string; storeId: string; partIndex: number; partCount: number; lines: Array<{ quantity: string }> };
  readonly openingLedger?: { stockParts: string[] };
};

const DATE = "2026-05-01";
const onContract = workItemValidator();
let env: PgTestEnv | null = null;
let admin: Pool;
let t: ReadyTenant;
let storeB = "";
let products: string[] = [];
const skipped = (): boolean => env === null;

beforeAll(async () => {
  env = await startPgEnvOrSkip("RTV-90 books cutover recovery");
  if (env !== null) admin = new Pool({ connectionString: env.adminUri });
}, 120_000);
afterAll(async () => {
  await admin?.end();
  if (env) await stopPgEnv(env);
});
beforeEach(async () => {
  if (skipped()) return;
  t = await seedReadyTenant(admin);
  storeB = randomUUID();
  products = [randomUUID(), randomUUID(), randomUUID()];
  await admin.query(`INSERT INTO stores (id, tenant_id, code, name, timezone) VALUES ($1, $2, 's2', 'S2', 'Africa/Cairo')`, [storeB, t.tenantId]);
  await admin.query(
    `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref)
     VALUES (gen_random_uuid(), $1, $2, 'stock', 'W-B')`,
    [t.tenantId, storeB],
  );
  await admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by)
     SELECT p, $1, 'P ' || p, 'standard', $2, $2 FROM unnest($3::uuid[]) p`,
    [t.tenantId, t.actorId, products],
  );
  await admin.query(
    `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
     SELECT gen_random_uuid(), $1, p, 'ITEM ' || p, 'confirmed', 'manual', $2, now() FROM unnest($3::uuid[]) p`,
    [t.tenantId, t.actorId, products],
  );
});

const service = (): BooksCutoverService => new BooksCutoverService(env!.app, erpReader());
const feed = (): ErpnextPostingService => new ErpnextPostingService(env!.app);
const line = (product: number, quantity: string): Stock[number]["lines"][number] => ({
  productId: products[product]!,
  quantity,
  unit: "kg",
  unitCost: "1",
  zeroCostConfirmed: false,
});
const stockOf = (a: string, b: string): Stock => [
  { storeId: t.storeId, lines: [line(0, a)] },
  { storeId: storeB, lines: [line(0, b)] },
];

/** A balanced batch of whole quantities at a cost of 1. */
function submit(stock: Stock, over: Partial<SubmitBooksCutoverBody> = {}): Promise<BooksCutoverBody> {
  const total = stock.flatMap((s) => s.lines).reduce((n, l) => n + Number(l.quantity), 0);
  const body: SubmitBooksCutoverBody = {
    expectedBatchId: null,
    cutoverDate: DATE,
    currencyCode: "EGP",
    stock,
    receivables: [],
    payables: [],
    journalLines: [{ accountRef: "Capital Stock - T", debit: "0", credit: String(total) }],
    accountant: { name: "Accountant", signedOn: DATE, fileSha256: "b".repeat(64) },
    ...over,
  };
  return service().submit({ tenantId: t.tenantId, actorUserId: t.actorId, requestId: null, body });
}

async function refused(work: Promise<unknown>): Promise<BooksCutoverRefusedError> {
  const batches = () => admin.query(`SELECT 1 FROM books_cutover_batches WHERE tenant_id = $1`, [t.tenantId]).then((r) => r.rowCount);
  const before = await batches();
  const err = await work.then(() => null, (e: unknown) => e);
  if (!(err instanceof BooksCutoverRefusedError)) throw err ?? new Error("expected a refusal");
  expect(await batches()).toBe(before);
  return err;
}

async function offered(): Promise<OpeningItem[]> {
  const page = await feed().pullPostings<OpeningItem>({ tenantId: t.tenantId, since: null, limit: 500 });
  const items = page.items.filter((i) => i.kind.startsWith("opening_"));
  for (const item of items) {
    onContract(item);
    expect(onContract.errors ?? []).toEqual([]);
  }
  return items;
}
const post = (item: FeedWorkItem) =>
  feed().ackOutcome({
    tenantId: t.tenantId,
    workItemRef: item.workItemRef,
    outcome: "posted",
    documentRef: { doctype: "Stock Reconciliation", name: `doc ${item.externalId}` },
  });
const reject = (item: FeedWorkItem) =>
  feed().ackOutcome({
    tenantId: t.tenantId,
    workItemRef: item.workItemRef,
    outcome: "permanently_rejected",
    reason: { category: "validation", message: "uom_mismatch: unit" },
  });
const live = (externalId: string, over: Partial<OpeningDocument> = {}): OpeningDocument => ({
  externalId,
  doctype: "Stock Reconciliation",
  name: `doc ${externalId}`,
  state: "submitted",
  ...over,
});
const look = (...documents: OpeningDocument[]) => lookInErpnext(env!, t.tenantId, documents);
const recovery = async () => (await service().read(t.tenantId)).recovery;

/** Store A's part posted and store B's was refused. Returns store A's reference and the batch. */
async function halfFailed(): Promise<{ batchId: string; posted: OpeningItem; failed: OpeningItem }> {
  const batchId = (await submit(stockOf("4", "6"))).latestBatchId!;
  const items = await offered();
  const posted = items.find((i) => i.openingStock?.storeId === t.storeId)!;
  const failed = items.find((i) => i.openingStock?.storeId === storeB)!;
  await post(posted);
  await reject(failed);
  return { batchId, posted, failed };
}

const repair = (workItemRef: string) =>
  new ErpnextReconciliationService(env!.app, new MembershipRepository(env!.app)).repairPosting({
    tenantId: t.tenantId,
    context: { userId: t.actorId, tenantId: t.tenantId, storeId: null, isPlatformAdmin: false, source: "session", storeAccess: { kind: "all" } },
    actorUserId: t.actorId,
    workItemRef,
  });

describe("RTV-90 a failed batch whose other part posted", () => {
  it("is replaced after a look: the posted part is kept and only the rest is offered", async () => {
    if (skipped()) return;
    const { batchId, posted } = await halfFailed();
    expect(await recovery()).toMatchObject({ blockedBy: "look_needed", lookedAt: null, failedPartCount: 1 });
    await look(live(posted.externalId));
    expect(await recovery()).toMatchObject({ blockedBy: null, keptPartCount: 1, gonePartCount: 0, documentCount: 0 });

    const next = await submit(stockOf("4.0", "7"), { expectedBatchId: batchId });
    expect(next).toMatchObject({ status: "posting", recovery: null });
    expect(next.stores.map((s) => [s.storeId, s.status]).sort()).toEqual([[t.storeId, "posted"], [storeB, "waiting"]].sort());
    const [again, ...others] = await offered();
    expect(others).toEqual([]);
    expect(again!.openingStock).toMatchObject({ storeId: storeB, partIndex: 1, partCount: 1, lines: [{ quantity: "7" }] });
    const audit = await admin.query<{ metadata: object }>(
      `SELECT metadata FROM audit_events WHERE tenant_id = $1 AND action = 'books_cutover.batch_submitted' ORDER BY occurred_at DESC LIMIT 1`,
      [t.tenantId],
    );
    expect(audit.rows[0]!.metadata).toMatchObject({ stock_part_count: 2, kept_part_count: 1 });

    await post(again!);
    const [ledger] = await offered();
    expect(ledger!.openingLedger!.stockParts).toEqual([posted.externalId, again!.externalId]);
    await post(ledger!);
    expect((await service().read(t.tenantId)).status).toBe("posted");
  });

  it("holds only the store whose part failed: purchases of the store whose part was kept go on", async () => {
    if (skipped()) return;
    const receipt = async (storeId: string): Promise<string> => {
      const id = randomUUID();
      await admin.query(
        `INSERT INTO erpnext_posting_status (id, tenant_id, store_id, kind, source_ref_id, source_system, external_id, payload_hash, status)
         VALUES ($1, $2, $3, 'purchase_receipt', $1, 'retail-tower', $5, $4, 'pending')`,
        [id, t.tenantId, storeId, "c".repeat(64), `purchase_receipt:${id}`],
      );
      return id;
    };
    const { batchId, posted } = await halfFailed();
    const [ofA, ofB] = [await receipt(t.storeId), await receipt(storeB)];
    await look(live(posted.externalId));
    await submit(stockOf("4", "7"), { expectedBatchId: batchId });
    // The page query itself: the receipts have no purchase behind them, so they cannot be projected to work items.
    const page = () =>
      runWithTenantContext(env!.app, { tenantId: t.tenantId, isPlatformAdmin: false }, async (c) =>
        (await c.query<{ id: string }>(POSTING_FEED_PAGE_SQL, [null, 500, false, false, t.tenantId, false])).rows.map((r) => r.id),
      );
    const now = await page();
    expect(now).toContain(ofA);
    expect(now).not.toContain(ofB);
    const part = await admin.query<{ id: string }>(
      `SELECT id FROM erpnext_posting_status WHERE tenant_id = $1 AND kind = 'opening_stock' AND status = 'pending'`,
      [t.tenantId],
    );
    await post({ workItemRef: part.rows[0]!.id, externalId: "of store B" } as FeedWorkItem);
    expect(await page()).toContain(ofB);
  });

  it("of two corrected files sent at once only one becomes the batch", async () => {
    if (skipped()) return;
    const { batchId, posted } = await halfFailed();
    await look(live(posted.externalId));
    const both = await Promise.allSettled(["7", "8"].map((b) => submit(stockOf("4", b), { expectedBatchId: batchId })));
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const lost = both.find((r): r is PromiseRejectedResult => r.status === "rejected")!;
    expect(lost.reason).toMatchObject({ code: "books_cutover_changed_concurrently" });
    expect((await offered()).length).toBe(1);
  });

  it("keeps the part through a second replacement, and a replacement that only changes the ledger offers just that", async () => {
    if (skipped()) return;
    const { batchId, posted } = await halfFailed();
    await look(live(posted.externalId));
    const second = await submit(stockOf("4", "7"), { expectedBatchId: batchId });
    const [b] = await offered();
    await post(b!);
    await reject((await offered())[0]!);
    expect((await service().read(t.tenantId)).status).toBe("failed");
    await look(live(posted.externalId), live(b!.externalId));
    expect(await recovery()).toMatchObject({ blockedBy: null, keptPartCount: 2 });
    await submit(stockOf("4", "7"), {
      expectedBatchId: second.latestBatchId,
      journalLines: [{ accountRef: "Owner Equity - T", debit: "0", credit: "11" }],
    });
    const items = await offered();
    expect(items.map((i) => i.kind)).toEqual(["opening_ledger"]);
    expect([...items[0]!.openingLedger!.stockParts].sort()).toEqual([posted.externalId, b!.externalId].sort());
  });

  it("one of two parts of a store posted: the store waits until the other one is posted too", async () => {
    if (skipped()) return;
    const more = Array.from({ length: 100 }, () => randomUUID());
    await admin.query(
      `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by)
       SELECT p, $1, 'P ' || p, 'standard', $2, $2 FROM unnest($3::uuid[]) p`,
      [t.tenantId, t.actorId, more],
    );
    await admin.query(
      `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
       SELECT gen_random_uuid(), $1, p, 'ITEM ' || p, 'confirmed', 'manual', $2, now() FROM unnest($3::uuid[]) p`,
      [t.tenantId, t.actorId, more],
    );
    products.push(...more);
    const lines = (last: string) => [...more.map((_, i) => line(3 + i, "1")), line(0, last)];
    const batchId = (await submit([{ storeId: t.storeId, lines: lines("5") }])).latestBatchId!;
    const [large, small] = await offered();
    expect([large!.openingStock!.lines.length, small!.openingStock!.lines.length]).toEqual([100, 1]);
    await post(large!);
    await reject(small!);
    await look(live(large!.externalId));
    const next = await submit([{ storeId: t.storeId, lines: lines("9") }], { expectedBatchId: batchId });
    expect(next.stores).toMatchObject([{ storeId: t.storeId, status: "posting" }]);
    expect((await offered()).map((i) => i.openingStock?.lines)).toMatchObject([[{ quantity: "9" }]]);
  });

  it("refuses a file that changes what ERPNext holds, and says where", async () => {
    if (skipped()) return;
    const { batchId, posted } = await halfFailed();
    await look(live(posted.externalId));
    const changed = await refused(submit(stockOf("5", "6"), { expectedBatchId: batchId }));
    expect([changed.code, changed.status]).toEqual(["opening_posted_part_changed", 409]);
    expect(changed.details).toMatchObject({
      cutoverDate: DATE,
      currencyCode: "EGP",
      changedLineCount: 1,
      changedLines: [{ storeId: t.storeId, posted: { quantity: "4" }, sent: { quantity: "5" } }],
    });
    const missing = await refused(submit([{ storeId: storeB, lines: [line(0, "6")] }], { expectedBatchId: batchId }));
    expect(missing.details).toMatchObject({ changedLineCount: 1, changedLines: [{ sent: null }] });
    const moved = await refused(submit(stockOf("4", "6"), { expectedBatchId: batchId, cutoverDate: "2026-05-02" }));
    expect([moved.code, moved.details]).toMatchObject(["opening_posted_part_changed", { cutoverDate: DATE, changedLineCount: 0 }]);
    await admin.query(`UPDATE erpnext_item_map SET erpnext_item_ref = 'ITEM other' WHERE tenant_product_id = $1`, [products[0]]);
    expect((await refused(submit(stockOf("4", "6"), { expectedBatchId: batchId }))).details).toMatchObject({ changedLines: [{ sent: null }] });
  });

  it("sends a posted part again when ERPNext lost it or a person cancelled it", async () => {
    if (skipped()) return;
    const { batchId } = await halfFailed();
    await look();
    expect(await recovery()).toMatchObject({ blockedBy: null, keptPartCount: 0, gonePartCount: 1 });
    await submit(stockOf("5", "6"), { expectedBatchId: batchId, cutoverDate: "2026-05-02" });
    expect((await offered()).map((i) => i.openingStock?.lines[0]?.quantity).sort()).toEqual(["5", "6"]);
  });

  it("refuses while ERPNext holds something of ours that is not a posted part, of any batch", async () => {
    if (skipped()) return;
    const { batchId, posted, failed } = await halfFailed();
    const leftover = `opening_stock:${randomUUID()}`;
    await look(live(posted.externalId), live(failed.externalId, { state: "draft" }), live(leftover));
    const view = await recovery();
    expect(view).toMatchObject({ blockedBy: "documents_unsettled", documentCount: 2 });
    expect(view!.documents.map((d) => [d.workItemRef, d.storeId, d.state])).toEqual([
      [failed.workItemRef, storeB, "draft"],
      [null, null, "submitted"],
    ]);
    expect((await refused(submit(stockOf("4", "6"), { expectedBatchId: batchId }))).code).toBe("opening_documents_unsettled");
  });

  it("refuses two products of a store that lead to one ERPNext Item", async () => {
    if (skipped()) return;
    await admin.query(`UPDATE erpnext_item_map SET erpnext_item_ref = 'ITEM same' WHERE tenant_id = $1`, [t.tenantId]);
    const err = await refused(submit([{ storeId: t.storeId, lines: [line(0, "1"), line(1, "2")] }]));
    expect([err.code, err.status]).toEqual(["opening_item_repeated", 422]);
  });
});

describe("RTV-90 which look counts", () => {
  it("not one asked for before the last change, nor an old one, nor a report that says nothing", async () => {
    if (skipped()) return;
    const batchId = (await submit(stockOf("4", "6"))).latestBatchId!;
    const [a, b] = await offered();
    await post(a!);
    const answer = await askErpnext(env!, t.tenantId);
    await reject(b!);
    await answer([live(a!.externalId)]);
    const next = () => submit(stockOf("4", "6"), { expectedBatchId: batchId });
    expect((await refused(next())).code).toBe("opening_look_needed");

    await (await askErpnext(env!, t.tenantId))(undefined);
    expect((await refused(next())).code).toBe("opening_look_needed");

    await look(live(a!.externalId));
    await admin.query(`UPDATE erpnext_supplier_balance_requests SET requested_at = requested_at - interval '16 minutes' WHERE tenant_id = $1`, [t.tenantId]);
    await admin.query(`UPDATE erpnext_posting_status SET updated_at = updated_at - interval '1 hour' WHERE tenant_id = $1`, [t.tenantId]);
    expect((await refused(next())).code).toBe("opening_look_needed");
  });

  it("not when a second Connector may have answered", async () => {
    if (skipped()) return;
    const { batchId, posted } = await halfFailed();
    await look(live(posted.externalId));
    await admin.query(
      `INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by, disabled_at)
       VALUES (gen_random_uuid(), $1::uuid, 'Test site', 'test-' || $1::text, 'pilot', $2, now())`,
      [t.tenantId, t.actorId],
    );
    expect((await recovery())!.blockedBy).toBe("connector_not_single");
    expect((await refused(submit(stockOf("4", "6"), { expectedBatchId: batchId }))).code).toBe("opening_look_needed");
  });

  it("a part that still waits comes first", async () => {
    if (skipped()) return;
    const batchId = (await submit(stockOf("4", "6"))).latestBatchId!;
    await reject((await offered())[0]!);
    await look();
    expect((await recovery())!.blockedBy).toBe("parts_waiting");
    expect((await refused(submit(stockOf("4", "6"), { expectedBatchId: batchId }))).code).toBe("books_cutover_already_posted");
  });
});

describe("RTV-90 offering a part again when only our knowledge is missing", () => {
  it("re-offers a reconciliation_required part and keeps its document in the audit; never after a replacement", async () => {
    if (skipped()) return;
    const batchId = (await submit(stockOf("4", "6"))).latestBatchId!;
    const [a, b] = await offered();
    await post(b!);
    const reconcile = () =>
      feed().ackOutcome({
        tenantId: t.tenantId,
        workItemRef: a!.workItemRef,
        outcome: "reconciliation_required",
        documentRef: { doctype: "Stock Reconciliation", name: "MAT-RECO-9" },
        reason: { category: "other", message: "the outcome is unknown" },
      });
    await reconcile();
    expect((await repair(a!.workItemRef)).repair.outcome).toBe("eligible_again");
    expect((await offered()).map((i) => i.workItemRef)).toEqual([a!.workItemRef]);
    const audit = await admin.query<{ metadata: Record<string, string> }>(
      `SELECT metadata FROM audit_events WHERE tenant_id = $1 AND action = 'erpnext_reconciliation.posting.repaired'`,
      [t.tenantId],
    );
    expect(audit.rows[0]!.metadata["reconciliation_document_ref"]).toContain("MAT-RECO-9");

    await reconcile();
    await look(live(b!.externalId));
    await submit(stockOf("4", "6"), { expectedBatchId: batchId });
    expect((await repair(a!.workItemRef)).repair.outcome).toBe("still_failing");
  });

  it("a part that is offered again and posts finishes the batch", async () => {
    if (skipped()) return;
    const { failed } = await halfFailed();
    await repair(failed.workItemRef);
    await post((await offered())[0]!);
    expect((await offered()).map((i) => i.kind)).toEqual(["opening_ledger"]);
  });
});
