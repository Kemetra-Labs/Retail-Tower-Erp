/**
 * RTV-92 (RTV-31 slice 2b-2): the opening of a tenant with a books start date, against real Postgres (every migration, the
 * NOBYPASSRLS `app_test` pool). Each test has its own tenant; what only ERPNext knows is injected.
 *
 *   - the wait: nothing but the opening is offered until its ledger has posted, then everything in the order of its
 *     documents' dates (RTV-126), also past the Connector's cursor, after a refusal and after a replacement; other tenants
 *     are untouched;
 *   - the submit: every condition alone, and all of them in one answer;
 *   - closing: each kind before the start, in each state; what is dated from the start on stays; a late answer opens nothing;
 *   - offering every refused part again.
 *
 * Goods on the way have their own spec (`books-opening.transfers.db.spec.ts`).
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { randomUUID } from "node:crypto";

import { lockPostingFeedSequence, POSTING_FEED_LOCK_NAMESPACE, runWithTenantContext } from "@data-pulse-2/db";
import { Client, Pool, type PoolClient } from "pg";

import type { OpeningPreconditionDetails } from "../../src/books-cutover/books-opening.conditions";
import type { SubmitBooksCutoverBody } from "../../src/books-cutover/books-cutover.query";
import { BooksCutoverRefusedError, BooksCutoverService, type BooksCutoverBody } from "../../src/books-cutover/books-cutover.service";
import type { BooksStartErpReader } from "../../src/books-cutover/books-start.settings";
import { MembershipRepository } from "../../src/context/membership.repository";
import { ErpnextReconciliationService } from "../../src/erp-sync/erpnext-reconciliation/erpnext-reconciliation.service";
import { lockInventorySettingsExclusive } from "../../src/inventory";
import { startPgEnvOrSkip } from "../_helpers/device-module-app";
import { workItemValidator } from "../_helpers/posting-feed-validator";
import { stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import { lookInErpnext } from "./__support__/look-in-erpnext";
import {
  BEFORE,
  connector,
  openingBatch,
  seedOpeningTenant,
  seedRow,
  START,
  type OpeningTenant,
  type RowSpec,
} from "./__support__/opening-tenant";
import { erpReader, READY_FACTS } from "./__support__/ready-tenant";

const AFTER = "2026-05-02";
let env: PgTestEnv | null = null;
let admin: Pool;
let t: OpeningTenant;
let erp = erpReader();
const skipped = (): boolean => env === null;

beforeAll(async () => {
  env = await startPgEnvOrSkip("RTV-92 books opening");
  if (env !== null) admin = new Pool({ connectionString: env.adminUri });
}, 120_000);
afterAll(async () => {
  await admin?.end();
  if (env) await stopPgEnv(env);
});
beforeEach(async () => {
  if (skipped()) return;
  t = await seedOpeningTenant(admin);
  erp = erpReader();
});

const service = (reader: BooksStartErpReader = erp): BooksCutoverService => new BooksCutoverService(env!.app, reader);
const submit = (body: SubmitBooksCutoverBody = openingBatch(t), reader?: BooksStartErpReader): Promise<BooksCutoverBody> =>
  service(reader).submit({ tenantId: t.tenantId, actorUserId: t.actorId, requestId: null, body });
const read = (): Promise<BooksCutoverBody> => service().read(t.tenantId);
const erpnext = (tenant = t) => connector(env!, tenant.tenantId);
const row = (spec: RowSpec, tenant = t): Promise<string> => seedRow(admin, tenant, spec);
const repair = (workItemRef: string) =>
  new ErpnextReconciliationService(env!.app, new MembershipRepository(env!.app)).repairPosting({
    tenantId: t.tenantId,
    context: { userId: t.actorId, tenantId: t.tenantId, storeId: null, isPlatformAdmin: false, source: "session", storeAccess: { kind: "all" } },
    actorUserId: t.actorId,
    workItemRef,
  });
const inTenant = <T>(work: (c: PoolClient) => Promise<T>): Promise<T> =>
  runWithTenantContext(env!.app, { tenantId: t.tenantId, isPlatformAdmin: false }, work);

async function refused(work: Promise<unknown>): Promise<BooksCutoverRefusedError> {
  const err: unknown = await work.then(() => null, (e: unknown) => e);
  if (!(err instanceof BooksCutoverRefusedError)) throw err ?? new Error("expected a refusal");
  return err;
}
async function unmet(work: Promise<unknown>): Promise<OpeningPreconditionDetails> {
  const err = await refused(work);
  expect([err.code, err.status]).toEqual(["opening_preconditions_unmet", 409]);
  return err.details as OpeningPreconditionDetails;
}
const stateOf = async (id: string) =>
  (
    await admin.query<{ status: string; category: string | null; message: string | null; closed: string | null }>(
      `SELECT status, rejection_category AS category, rejection_message AS message, closed_reason AS closed FROM erpnext_posting_status WHERE id = $1`,
      [id],
    )
  ).rows[0]!;

/** One waiting row of every kind that is not a transfer leg, in this order, some without a store. */
async function oneOfEach(day: string, tenant = t): Promise<string[]> {
  const ids: string[] = [];
  for (const kind of ["supplier_payment", "sale", "return", "void", "refund", "count", "purchase_receipt", "purchase_invoice", "purchase_return"] as const) {
    ids.push(await row({ kind, day, storeId: kind === "sale" ? tenant.storeB : tenant.storeId }, tenant));
  }
  return ids;
}

/**
 * The order `oneOfEach` leaves in once the opening posts (RTV-126): the count and the refund at noon; the receipt before
 * the sale at the end of that day, then the return and void; last the rows with no document here, dated when they were
 * written. `later` sales written after it join the first sale.
 */
function inDocumentOrder(ids: readonly string[], ...later: string[]): string[] {
  const [payment, sale, ret, voided, refund, count, receipt, invoice, purchaseReturn] = ids as string[];
  return [count!, refund!, receipt!, sale!, ...later, ret!, voided!, payment!, invoice!, purchaseReturn!];
}

describe("the wait", () => {
  it("offers nothing without an opening, whatever the kind, and says so; another tenant is untouched", async () => {
    if (skipped()) return;
    const waiting = await oneOfEach(AFTER);
    const other = await seedOpeningTenant(admin, null);
    const theirs = await oneOfEach(AFTER, other);
    expect(await erpnext().page()).toEqual([]);
    expect(await erpnext(other).page()).toEqual(theirs);
    expect((await read()).wait).toMatchObject({ startDate: START, waiting: true, waitingCount: waiting.length, closedCount: 0, unmet: [] });
    expect((await service().read(other.tenantId)).wait).toBeNull();
  });

  it("offers the opening alone, then everything in date order, past the Connector's cursor", async () => {
    if (skipped()) return;
    const waiting = await oneOfEach(AFTER);
    await submit();
    const stock = await erpnext().page();
    const items = await erpnext().openings();
    expect(items.map((i) => i.workItemRef)).toEqual(stock);
    expect(items.map((i) => [i.kind, i.openingStock?.requireEmptyBooks])).toEqual([["opening_stock", true], ["opening_stock", true]]);
    for (const id of stock) await erpnext().post(id);
    // Not store by store: a posted stock part releases nothing, and the read says the sales still wait.
    const [ledger, ...rest] = await erpnext().openings();
    expect(rest).toEqual([]);
    expect(await erpnext().page()).toEqual([ledger!.workItemRef]);
    expect(ledger!.openingLedger).toMatchObject({ requireEmptyBooks: true });
    const onContract = workItemValidator();
    for (const item of [...items, ledger!]) {
      onContract(item);
      expect(onContract.errors ?? []).toEqual([]);
    }
    expect((await read()).stores.find((s) => s.storeId === t.storeB)).toMatchObject({ status: "posted", heldSalesCount: 1 });
    const cursor = (await admin.query<{ s: string }>(`SELECT max(sequence)::text AS s FROM erpnext_posting_status WHERE tenant_id = $1`, [t.tenantId])).rows[0]!.s;
    await erpnext().post(ledger!.workItemRef);
    expect(await erpnext().page(cursor)).toEqual(inDocumentOrder(waiting));
    expect(await read()).toMatchObject({ status: "posted", wait: { waiting: false, waitingCount: 0, unmet: [], transfersOnTheWay: [] } });
    expect((await read()).stores.map((s) => s.heldSalesCount)).toEqual([0, 0]);
  });

  it("goes on through a refused ledger and a replacement, and still releases in date order", async () => {
    if (skipped()) return;
    const waiting = await oneOfEach(AFTER);
    const first = await submit();
    const stock = await erpnext().openings();
    for (const item of stock) await erpnext().post(item.workItemRef);
    await erpnext().refuse((await erpnext().openings())[0]!.workItemRef);
    expect(await erpnext().page()).toEqual([]);
    expect(await read()).toMatchObject({ status: "failed", wait: { waiting: true, waitingCount: waiting.length } });
    await lookInErpnext(
      env!,
      t.tenantId,
      stock.map((i) => ({ externalId: i.externalId, doctype: "Stock Reconciliation", name: `doc ${i.workItemRef}`, state: "submitted" })),
    );
    // ERPNext holds our own documents now: for a replacement that is not a reason to refuse.
    erp.facts = { ...READY_FACTS, history: "present" };
    await submit(openingBatch(t, { expectedBatchId: first.latestBatchId }));
    const later = await row({ kind: "sale", day: AFTER });
    const [ledger, ...rest] = await erpnext().openings();
    expect([ledger!.kind, rest]).toEqual(["opening_ledger", []]);
    await erpnext().post(ledger!.workItemRef);
    expect(await erpnext().page()).toEqual(inDocumentOrder(waiting, later));
  });

  it("a repair during the wait keeps waiting", async () => {
    if (skipped()) return;
    const id = await row({ kind: "sale", day: AFTER, state: "unmapped_item" });
    await admin.query(
      `INSERT INTO sale_lines (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount, tax_amount, unit, tenant_product_ref)
       SELECT gen_random_uuid(), sale_id, tenant_id, store_id, 'P', 5, 'EGP', 1, 5, 0, 'kg', $2 FROM erpnext_posting_status WHERE id = $1`,
      [id, t.products[0]],
    );
    await repair(id);
    expect(await stateOf(id)).toMatchObject({ status: "pending" });
    expect(await erpnext().page()).toEqual([]);
  });

  it("releases 50,000 rows in the order they had, without a slow plan", async () => {
    if (skipped()) return;
    await releaseBacklog();
  }, 120_000);
});

/** 50,000 purchases wait; the opening posts; they are offered after it, in their order, and fast. */
async function releaseBacklog(): Promise<void> {
  await admin.query(
    `INSERT INTO erpnext_posting_status (id, tenant_id, store_id, kind, source_ref_id, source_system, external_id, payload_hash, status, retry_count)
     SELECT gen_random_uuid(), $1, NULL, 'purchase_invoice', gen_random_uuid(), 'retail-tower', 'bulk:' || n, repeat('c', 64), 'pending', 0
       FROM generate_series(1, 50000) n ORDER BY n`,
    [t.tenantId],
  );
  // Far above the usual second: the plan this guards against takes a minute.
  expect(await secondsOf(() => submit())).toBeLessThan(20);
  for (const item of await erpnext().openings()) await erpnext().post(item.workItemRef);
  const [ledger] = await erpnext().openings();
  const seconds = await secondsOf(() => erpnext().post(ledger!.workItemRef));
  const r = await admin.query<{ out_of_order: number; n: number; lowest: string; opening: string }>(
    `SELECT count(*) FILTER (WHERE external_id <> 'bulk:' || rn)::int AS out_of_order, count(*)::int AS n, min(sequence)::text AS lowest,
            (SELECT max(sequence)::text FROM erpnext_posting_status WHERE tenant_id = $1 AND kind LIKE 'opening_%') AS opening
       FROM (SELECT external_id, sequence, row_number() OVER (ORDER BY sequence) AS rn FROM erpnext_posting_status
              WHERE tenant_id = $1 AND kind = 'purchase_invoice') x`,
    [t.tenantId],
  );
  expect(r.rows[0]).toMatchObject({ out_of_order: 0, n: 50_000 });
  expect(BigInt(r.rows[0]!.lowest)).toBeGreaterThan(BigInt(r.rows[0]!.opening));
  // About 3 s on an idle 4 CPU machine and over 5 s on a loaded runner; the slow plan this guards against takes a minute.
  expect(seconds).toBeLessThan(15);
}

async function secondsOf(work: () => Promise<unknown>): Promise<number> {
  const started = Date.now();
  await work();
  return (Date.now() - started) / 1000;
}

/**
 * Statistics taken while this shop had no posting at all, and kept that way: the planner then expects one row for it
 * however many it gets, as it did on CI when autovacuum had looked between two specs.
 */
describe("with statistics from before the shop's backlog", () => {
  const TABLES = ["erpnext_posting_status", "sales"] as const;
  beforeEach(async () => {
    if (skipped()) return;
    await oneOfEach(AFTER, await seedOpeningTenant(admin));
    for (const table of TABLES) {
      await admin.query(`ALTER TABLE ${table} SET (autovacuum_enabled = false)`);
      await admin.query(`ANALYZE ${table}`);
    }
  });
  afterEach(async () => {
    if (skipped()) return;
    for (const table of TABLES) await admin.query(`ALTER TABLE ${table} RESET (autovacuum_enabled)`);
  });

  it("releases 50,000 rows in the same time and order", async () => {
    if (skipped()) return;
    await releaseBacklog();
  }, 120_000);

  it("closes 10,000 sales from before the start without reading them once for every one", async () => {
    if (skipped()) return;
    await admin.query(
      `WITH s AS (
         INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date, source_system, external_id, payload_hash, created_by)
         SELECT gen_random_uuid(), $1, $2, 'EGP', 5, now(), $3, 'pos', 'history:' || n, repeat('c', 64), $4 FROM generate_series(1, 10000) n
         RETURNING id)
       INSERT INTO erpnext_posting_status (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash, status, retry_count)
       SELECT gen_random_uuid(), $1, $2, id, 'sale_post', id, 'pos', 'sale:' || id, repeat('c', 64), 'pending', 0 FROM s`,
      [t.tenantId, t.storeId, BEFORE, t.actorId],
    );
    let closed: BooksCutoverBody | undefined;
    // About a second here; over half a minute with the nested loops.
    expect(await secondsOf(async () => (closed = await submit()))).toBeLessThan(15);
    expect(closed!.wait).toMatchObject({ closedCount: 10_000, waitingCount: 0 });
  }, 120_000);
});

describe("what the submit needs", () => {
  const health = (assignment: string) => admin.query(`UPDATE connector_health SET ${assignment} WHERE tenant_id = $1`, [t.tenantId]);
  const settings = (columns: string, values: string) =>
    admin.query(`INSERT INTO tenant_inventory_settings (tenant_id, updated_by, ${columns}) VALUES ($1, $2, ${values})`, [t.tenantId, t.actorId]);
  const secondConnector = () =>
    admin.query(
      `INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by)
       VALUES (gen_random_uuid(), $1, 'Second', 'second.test', 'staging', $2)`,
      [t.tenantId, t.actorId],
    );
  const CASES: readonly (readonly [code: string, arrange: () => unknown])[] = [
    ["store_unmapped", () => admin.query(`UPDATE erpnext_warehouse_map SET retired_at = now() WHERE store_id = $1`, [t.storeB])],
    ["store_time_zone_differs", () => health(`site_timezone = 'Asia/Dubai'`)],
    ["connector_not_single", secondConnector],
    ["opening_kinds_not_accepted", () => health(`accepted_work_item_kinds = array_remove(accepted_work_item_kinds, 'opening_ledger')`)],
    ["connector_update_needed", () => (erp.facts = { ...erp.facts, emptyBooksCheck: false })],
    ["erp_history_unknown", () => (erp.facts = { ...erp.facts, history: "unknown" })],
    ["erp_history_exists", () => (erp.facts = { ...erp.facts, history: "present" })],
    ["fiscal_year_unknown", () => (erp.facts = { ...erp.facts, fiscalYear: "unknown" })],
    ["fiscal_year_missing", () => (erp.facts = { ...erp.facts, fiscalYear: "missing", uncoveredDays: ["2025-02-01"] })],
    ["sale_effects_on", () => settings("sale_effects_activated_at, sale_effects_activated_by", "now(), $2")],
    ["tracked_selling_on", () => settings("tracked_selling_enabled, tracked_selling_changed_at, tracked_selling_changed_by", "true, now(), $2")],
    ["purchases_before_start", () => row({ kind: "purchase_receipt", day: BEFORE, state: "posted" })],
  ];

  it.each(CASES)("%s: refused alone, shown by the read, and nothing is written", async (code, arrange) => {
    if (skipped()) return;
    const old = await row({ kind: "sale", day: BEFORE });
    await arrange();
    const details = await unmet(submit());
    expect(details.unmet).toEqual([code]);
    expect(details.fiscalYearMissingDays).toEqual(code === "fiscal_year_missing" ? ["2025-02-01"] : []);
    expect((await read()).wait!.unmet).toEqual([code]);
    expect((await read()).status).toBe("not_started");
    expect((await stateOf(old)).status).toBe("pending");
  });

  it("everything unmet comes in one answer, in the contract's order", async () => {
    if (skipped()) return;
    await health(`site_timezone = 'Asia/Dubai', accepted_work_item_kinds = '{}'`);
    await secondConnector();
    await settings("sale_effects_activated_at, sale_effects_activated_by", "now(), $2");
    await row({ kind: "purchase_receipt", day: BEFORE });
    erp.facts = { ...erp.facts, history: "present", fiscalYear: "missing", emptyBooksCheck: false };
    expect((await unmet(submit(openingBatch(t, { countedTransfers: [randomUUID()] })))).unmet).toEqual([
      "store_time_zone_differs",
      "connector_not_single",
      "opening_kinds_not_accepted",
      "connector_update_needed",
      "erp_history_exists",
      "fiscal_year_missing",
      "sale_effects_on",
      "purchases_before_start",
      "transfers_on_the_way",
    ]);
  });

  it("a purchase from the start on is no obstacle", async () => {
    if (skipped()) return;
    await row({ kind: "purchase_receipt", day: START });
    expect((await submit()).status).toBe("submitted");
  });

  it("the start day must have begun in every store that holds stock", async () => {
    if (skipped()) return;
    const at = (zone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date());
    const early = await seedOpeningTenant(admin, at("Pacific/Kiritimati"));
    t = early;
    await admin.query(`UPDATE stores SET timezone = 'Pacific/Kiritimati' WHERE tenant_id = $1`, [t.tenantId]);
    await health(`site_timezone = 'Pacific/Kiritimati'`);
    const body = () => openingBatch(t, { cutoverDate: at("Pacific/Kiritimati") });
    await admin.query(`UPDATE stores SET timezone = 'Pacific/Pago_Pago' WHERE id = $1`, [t.storeB]);
    expect((await unmet(submit(body()))).unmet).toEqual(["start_day_not_begun", "store_time_zone_differs"]);
    await admin.query(`UPDATE stores SET timezone = 'Pacific/Kiritimati' WHERE id = $1`, [t.storeB]);
    expect((await submit(body())).status).toBe("submitted");
  });

  it("asks ERPNext's years for the start and for the date of every old debt", async () => {
    if (skipped()) return;
    let asked: readonly string[] = [];
    const reader: BooksStartErpReader = { read: async (_c, _t, days) => ((asked = days), { ...READY_FACTS, fiscalYear: "missing", uncoveredDays: ["2024-12-31"] }) };
    const debt = (postingDate: string) => ({ partyId: t.supplierId, legacyInvoiceNumber: postingDate, postingDate, dueDate: START, outstandingAmount: "5" });
    const body = openingBatch(t, { payables: [debt("2026-01-05"), debt("2024-12-31")], receivables: [debt("2024-12-31")] });
    expect(await unmet(submit(body, reader))).toMatchObject({ unmet: ["fiscal_year_missing"], fiscalYearMissingDays: ["2024-12-31"] });
    expect(asked).toEqual(["2024-12-31", "2026-01-05", START]);
  });

  it("without a start date nothing is checked or closed, and countedTransfers is refused", async () => {
    if (skipped()) return;
    t = await seedOpeningTenant(admin, null);
    erp.facts = { ...READY_FACTS, history: "present", fiscalYear: "missing", emptyBooksCheck: false };
    const old = await row({ kind: "sale", day: BEFORE });
    await expect(submit(openingBatch(t, { countedTransfers: [] }))).rejects.toMatchObject({ name: "OpeningBatchInvalidError" });
    expect((await submit()).wait).toBeNull();
    expect(await stateOf(old)).toMatchObject({ status: "pending", closed: null });
    const [stock] = await erpnext().openings();
    expect(stock!.openingStock).not.toHaveProperty("requireEmptyBooks");
  });

  it("takes the purchasing, feed and stock settings locks in that order, and reads the clock only then", async () => {
    if (skipped()) return;
    const query = jest.spyOn(Client.prototype, "query");
    try {
      await submit();
      const markers = ["tenant_purchasing_settings:", POSTING_FEED_LOCK_NAMESPACE, "tenant_inventory_settings:", "SELECT clock_timestamp() AS now"];
      const steps = (query.mock.calls as unknown[][]).map((c) => markers.find((m) => JSON.stringify(c.slice(0, 2)).includes(m))).filter((m) => m !== undefined);
      expect(steps.slice(0, 4)).toEqual(markers);
    } finally {
      query.mockRestore();
    }
  });

  it("sees sale effects being switched on at the same moment", async () => {
    if (skipped()) return;
    let work: Promise<OpeningPreconditionDetails> | undefined;
    await inTenant(async (c) => {
      await lockInventorySettingsExclusive(c, t.tenantId);
      work = unmet(submit());
      await new Promise((r) => setTimeout(r, 300));
      await c.query(
        `INSERT INTO tenant_inventory_settings (tenant_id, updated_by, sale_effects_activated_at, sale_effects_activated_by) VALUES ($1, $2, now(), $2)`,
        [t.tenantId, t.actorId],
      );
    });
    expect((await work!).unmet).toEqual(["sale_effects_on"]);
  });
});

describe("closing what is from before the start", () => {
  const CLOSED: readonly (readonly [RowSpec, reason: string])[] = [
    [{ kind: "sale", day: BEFORE }, "before_books_start"],
    [{ kind: "sale", day: BEFORE, state: "failed_transient" }, "before_books_start"],
    [{ kind: "sale", day: BEFORE, state: "unmapped_item" }, "before_books_start"],
    [{ kind: "sale", day: BEFORE, state: "reconciliation_required" }, "before_books_start"],
    [{ kind: "return", day: BEFORE, saleDay: BEFORE }, "before_books_start"],
    [{ kind: "return", day: START, saleDay: BEFORE }, "return_of_older_sale"],
    [{ kind: "void", day: AFTER, saleDay: BEFORE }, "return_of_older_sale"],
    [{ kind: "refund", day: AFTER, saleDay: BEFORE }, "return_of_older_sale"],
    [{ kind: "refund", day: BEFORE, saleDay: BEFORE }, "before_books_start"],
    [{ kind: "count", day: BEFORE }, "before_books_start"],
  ];
  const KEPT: readonly RowSpec[] = [
    { kind: "sale", day: START },
    { kind: "sale", day: START, state: "unmapped_item" },
    { kind: "return", day: START, saleDay: START },
    { kind: "count", day: START },
    { kind: "sale", day: BEFORE, state: "posted" },
  ];

  it("closes each kind in each state, keeps why ERPNext refused it, and leaves the rest", async () => {
    if (skipped()) return;
    const closed: string[] = [];
    const kept: string[] = [];
    for (const [spec] of CLOSED) closed.push(await row(spec));
    for (const spec of KEPT) kept.push(await row(spec));
    const before = await Promise.all([...closed, ...kept].map(stateOf));
    const body = await submit();
    for (const [i, [spec, reason]] of CLOSED.entries()) {
      const { category, message } = before[i]!;
      expect([spec, await stateOf(closed[i]!)]).toEqual([
        spec,
        { status: "permanently_rejected", category: category ?? reason, message, closed: reason },
      ]);
    }
    expect(await Promise.all(kept.map(stateOf))).toEqual(before.slice(closed.length));
    expect(body.wait).toMatchObject({
      closedCount: CLOSED.length,
      returnsOfOlderSalesCount: 3,
      waitingCount: 3,
      documentsBeforeStartCount: 1,
      documentsBeforeStart: [{ doctype: "Sales Invoice", name: "SINV-9", kind: "sale_post", storeId: t.storeId }],
    });
    const audit = await admin.query<{ metadata: object }>(
      `SELECT metadata FROM audit_events WHERE tenant_id = $1 AND action = 'books_cutover.batch_submitted'`,
      [t.tenantId],
    );
    expect(audit.rows[0]!.metadata).toMatchObject({ closed_posting_count: CLOSED.length, counted_transfer_ids: [] });
    // The closed count's session is settled; it does not stay `posting` for good.
    const sessions = await admin.query<{ state: string; n: number }>(
      `SELECT state, count(*)::int AS n FROM count_sessions WHERE tenant_id = $1 GROUP BY state ORDER BY state`,
      [t.tenantId],
    );
    expect(sessions.rows).toEqual([{ state: "needs_attention", n: 1 }, { state: "posting", n: 1 }]);
    await erpnext().postOpening();
    // The count at noon, then the sale and its return at the end of that day.
    expect(await erpnext().page()).toEqual([kept[3], kept[0], kept[2]]);
  });

  it("a closed row is not repaired, and a late answer opens nothing but keeps the document it names", async () => {
    if (skipped()) return;
    const [repaired, posted] = [await row({ kind: "sale", day: BEFORE }), await row({ kind: "sale", day: BEFORE })];
    await submit();
    expect(await repair(repaired)).toMatchObject({ repair: { outcome: "still_failing" } });
    await erpnext().post(posted, "SINV-LATE");
    for (const id of [repaired, posted]) expect(await stateOf(id)).toMatchObject({ status: "permanently_rejected", closed: "before_books_start" });
    expect((await read()).wait!.documentsBeforeStart).toMatchObject([{ name: "SINV-LATE" }]);
  });

  it("waits for a sale that is being processed at the same moment, and closes it", async () => {
    if (skipped()) return;
    let work: Promise<BooksCutoverBody> | undefined;
    let id = "";
    await inTenant(async (c) => {
      await lockPostingFeedSequence(c, t.tenantId);
      work = submit();
      await new Promise((r) => setTimeout(r, 300));
      id = await row({ kind: "sale", day: BEFORE });
    });
    await work;
    expect((await stateOf(id)).closed).toBe("before_books_start");
  });

  it("a replacement closes what was added since, and does not touch another tenant", async () => {
    if (skipped()) return;
    const other = await seedOpeningTenant(admin);
    const theirs = await row({ kind: "sale", day: BEFORE }, other);
    const first = await submit();
    for (const item of await erpnext().openings()) await erpnext().refuse(item.workItemRef);
    const late = await row({ kind: "sale", day: BEFORE });
    await lookInErpnext(env!, t.tenantId, []);
    await submit(openingBatch(t, { expectedBatchId: first.latestBatchId }));
    expect((await stateOf(late)).closed).toBe("before_books_start");
    expect((await stateOf(theirs)).closed).toBeNull();
  });
});

describe("offering the refused parts again", () => {
  const again = (expectedBatchId: string) =>
    service().offerAgain({ tenantId: t.tenantId, actorUserId: t.actorId, requestId: null, expectedBatchId });
  const audits = async () =>
    (await admin.query<{ target_id: string; metadata: object }>(`SELECT target_id::text AS target_id, metadata FROM audit_events WHERE tenant_id = $1 AND action = 'books_cutover.parts_offered_again'`, [t.tenantId])).rows;

  it("offers every refused part at once with what they were, and writes one audit row", async () => {
    if (skipped()) return;
    const batchId = (await submit()).latestBatchId!;
    const parts = await erpnext().openings();
    await erpnext().refuse(parts[0]!.workItemRef, "books_not_empty: JV-1");
    await erpnext().feed.ackOutcome({
      tenantId: t.tenantId,
      workItemRef: parts[1]!.workItemRef,
      outcome: "reconciliation_required",
      reason: { category: "reconciliation_required", message: "found one" },
      documentRef: { doctype: "Stock Reconciliation", name: "RECO-7" },
    });
    expect((await read()).status).toBe("failed");
    const body = await again(batchId);
    expect(body).toMatchObject({ status: "submitted", latestBatchId: batchId });
    const offered = await erpnext().openings();
    expect(offered.map((i) => [i.workItemRef, i.payloadHash]).sort()).toEqual(parts.map((i) => [i.workItemRef, i.payloadHash]).sort());
    expect(await audits()).toEqual([
      { target_id: batchId, metadata: { part_count: 2, document_refs: [{ doctype: "Stock Reconciliation", name: "RECO-7" }] } },
    ]);
  });

  it("with nothing refused it changes nothing; a batch that is not the latest is a 409", async () => {
    if (skipped()) return;
    const batchId = (await submit()).latestBatchId!;
    const before = await erpnext().page();
    expect((await again(batchId)).status).toBe("submitted");
    expect(await erpnext().page()).toEqual(before);
    expect(await audits()).toEqual([]);
    expect((await refused(again(randomUUID()))).code).toBe("books_cutover_changed_concurrently");
  });

  it("leaves out a ledger that only a replacement can help, and works for a tenant without a start date", async () => {
    if (skipped()) return;
    t = await seedOpeningTenant(admin, null);
    const batchId = (await submit()).latestBatchId!;
    for (const item of await erpnext().openings()) await erpnext().post(item.workItemRef);
    const [ledger] = await erpnext().openings();
    await erpnext().refuse(ledger!.workItemRef, "stock_part_cancelled: RECO-1");
    expect((await again(batchId)).status).toBe("failed");
    expect(await erpnext().openings()).toEqual([]);
    expect(await audits()).toEqual([]);
  });
});

describe("a start date that was moved", () => {
  it("counts from the latest one, and since the first", async () => {
    if (skipped()) return;
    const head = await admin.query<{ id: string; at: Date }>(`SELECT id, recorded_at AS at FROM books_start_dates WHERE tenant_id = $1`, [t.tenantId]);
    await admin.query(
      `INSERT INTO books_start_dates (id, tenant_id, start_date, replaces_id, recorded_by_user_id) VALUES (gen_random_uuid(), $1, $2, $3, $4)`,
      [t.tenantId, AFTER, head.rows[0]!.id, t.actorId],
    );
    expect((await refused(submit())).code).toBe("books_start_mismatch");
    const onStart = await row({ kind: "sale", day: START });
    const { wait } = await submit(openingBatch(t, { cutoverDate: AFTER }));
    expect(wait).toMatchObject({ startDate: AFTER, since: head.rows[0]!.at.toISOString(), closedCount: 1 });
    expect((await stateOf(onStart)).closed).toBe("before_books_start");
  });
});
