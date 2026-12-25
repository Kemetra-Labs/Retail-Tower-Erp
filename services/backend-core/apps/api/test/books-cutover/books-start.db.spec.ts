/**
 * RTV-81 (RTV-31 slice 2a) — the books start date against real Postgres (every migration incl. 0179, the NOBYPASSRLS
 * `app_test` pool). Each test has its own tenant that meets every condition; the ERPNext facts are injected, because no
 * Connector reports them yet.
 *
 *   - record, move and the audit rows; an unchanged date writes nothing;
 *   - a day that has begun somewhere on Earth is never accepted, and a recorded day that has begun is fixed;
 *   - each condition refuses the first date; a move is refused only by those that make any date wrong;
 *   - two owners at once: one wins, the other is told; a write waits for each of the three locks;
 *   - the opening submit must use the recorded date and older invoices; with no date it is unchanged.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { randomUUID } from "node:crypto";

import { lockPostingFeedSequence, POSTING_FEED_LOCK_NAMESPACE, runWithTenantContext } from "@data-pulse-2/db";
import { Client, Pool, type PoolClient } from "pg";

import type { SubmitBooksCutoverBody } from "../../src/books-cutover/books-cutover.query";
import { OpeningBatchInvalidError } from "../../src/books-cutover/books-cutover.rules";
import { BooksCutoverRefusedError, BooksCutoverService } from "../../src/books-cutover/books-cutover.service";
import { BooksStartRefusedError, BooksStartService, type BooksStartBody } from "../../src/books-cutover/books-start.service";
import { lockInventorySettingsExclusive } from "../../src/inventory";
import { lockPurchasingSettings } from "../../src/purchasing";
import { startPgEnvOrSkip } from "../_helpers/device-module-app";
import { stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import { erpReader, READY_FACTS, seedReadyTenant, startDay, type ReadyTenant } from "./__support__/ready-tenant";

let env: PgTestEnv | null = null;
let admin: Pool;
let t: ReadyTenant;
let erp = erpReader();
const skipped = (): boolean => env === null;

const service = (): BooksStartService => new BooksStartService(env!.app, true, erp);

const set = (startDate: string, expectedRecordId: string | null = null): Promise<BooksStartBody> =>
  service().set({ tenantId: t.tenantId, actorUserId: t.actorId, requestId: null, startDate, expectedRecordId });

/** The refusal as `code` or `code: unmet,...`. */
async function refusal(work: Promise<unknown>): Promise<string> {
  const err = await work.then(
    () => null,
    (e: unknown) => e,
  );
  if (err instanceof BooksCutoverRefusedError) return err.code;
  if (err instanceof OpeningBatchInvalidError) return "validation_error";
  if (!(err instanceof BooksStartRefusedError)) throw new Error(`expected a refusal, got ${String(err)}`);
  return err.details === null ? err.code : `${err.code}: ${err.details.unmet.map((u) => u.code).join(",")}`;
}

const UNMET = "books_start_preconditions_unmet";

async function rows(): Promise<{ id: string; start: string; replaces: string | null }[]> {
  const r = await admin.query<{ id: string; start: string; replaces: string | null }>(
    `SELECT id::text AS id, start_date::text AS start, replaces_id::text AS replaces FROM books_start_dates
      WHERE tenant_id = $1 ORDER BY recorded_at`,
    [t.tenantId],
  );
  return r.rows;
}

/** A date recorded earlier, written directly: the service never accepts a day that has begun. */
async function recorded(startDate: string): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO books_start_dates (id, tenant_id, start_date, recorded_by_user_id) VALUES ($1, $2, $3, $4)`, [
    id,
    t.tenantId,
    startDate,
    t.actorId,
  ]);
  return id;
}

async function sale(businessDate: string): Promise<string> {
  const id = randomUUID();
  await admin.query(
    `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date, source_system,
                        external_id, payload_hash, created_by)
     VALUES ($1::uuid, $2, $3, 'EGP', 5, now(), $4, 'pos', $1::text, repeat('c', 64), $5)`,
    [id, t.tenantId, t.storeId, businessDate, t.actorId],
  );
  return id;
}

async function posting(status: string, category: string | null): Promise<void> {
  const saleId = await sale("2026-05-01");
  await admin.query(
    `INSERT INTO erpnext_posting_status (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id,
                                         payload_hash, status, rejection_category)
     VALUES (gen_random_uuid(), $1, $2, $3::uuid, 'sale_post', $3::uuid, 'pos', $3::text, repeat('c', 64), $4, $5)`,
    [t.tenantId, t.storeId, saleId, status, category],
  );
}

const health = (assignment: string): Promise<unknown> =>
  admin.query(`UPDATE connector_health SET ${assignment} WHERE tenant_id = $1`, [t.tenantId]);

const settings = (columns: string, values: string): Promise<unknown> =>
  admin.query(`INSERT INTO tenant_inventory_settings (tenant_id, updated_by, ${columns}) VALUES ($1, $2, ${values})`, [
    t.tenantId,
    t.actorId,
  ]);

function batch(over: Partial<SubmitBooksCutoverBody> = {}): SubmitBooksCutoverBody {
  return {
    expectedBatchId: null,
    cutoverDate: "2026-05-01",
    currencyCode: "EGP",
    stock: [],
    receivables: [],
    payables: [],
    journalLines: [
      { accountRef: "Capital Stock", debit: "0", credit: "100" },
      { accountRef: "Cash", debit: "100", credit: "0" },
    ],
    accountant: { name: "Lab Accountant", signedOn: "2026-05-01", fileSha256: "b".repeat(64) },
    ...over,
  };
}

const submit = (body: SubmitBooksCutoverBody): Promise<unknown> =>
  new BooksCutoverService(env!.app, erp).submit({ tenantId: t.tenantId, actorUserId: t.actorId, requestId: null, body, now: new Date() });

beforeAll(async () => {
  env = await startPgEnvOrSkip("RTV-81 books start");
  if (env !== null) admin = new Pool({ connectionString: env.adminUri });
}, 120_000);

afterAll(async () => {
  await admin?.end();
  if (env) await stopPgEnv(env);
});

beforeEach(async () => {
  if (skipped()) return;
  t = await seedReadyTenant(admin);
  erp = erpReader();
});

describe("record and move", () => {
  it("records a future day, moves it, and audits both; the same day again writes nothing", async () => {
    if (skipped()) return;
    expect(await service().read(t.tenantId)).toEqual({
      tenantId: t.tenantId,
      recordId: null,
      startDate: null,
      recordedAt: null,
      recordedByUserId: null,
      recordingEnabled: true,
      fixed: false,
      unmet: [],
    });
    const first = await set(startDay(10));
    expect(first).toMatchObject({ startDate: startDay(10), recordedByUserId: t.actorId, fixed: false, unmet: [] });
    const second = await set(startDay(5), first.recordId);
    expect(second.startDate).toBe(startDay(5));
    expect(await set(startDay(5), second.recordId)).toEqual(second);
    expect(await rows()).toEqual([
      { id: first.recordId, start: startDay(10), replaces: null },
      { id: second.recordId, start: startDay(5), replaces: first.recordId },
    ]);
    const audit = await admin.query<{ target_id: string; metadata: unknown }>(
      `SELECT target_id::text AS target_id, metadata FROM audit_events
        WHERE tenant_id = $1 AND action = 'books_start.recorded' ORDER BY occurred_at`,
      [t.tenantId],
    );
    expect(audit.rows).toEqual([
      { target_id: first.recordId, metadata: { replaces_record_id: null, old_start_date: null, new_start_date: startDay(10) } },
      {
        target_id: second.recordId,
        metadata: { replaces_record_id: first.recordId, old_start_date: startDay(10), new_start_date: startDay(5) },
      },
    ]);
  });

  it("refuses a day that has begun somewhere on Earth, for a first date and for a move", async () => {
    if (skipped()) return;
    expect(await refusal(set(startDay(0)))).toBe("books_start_not_future");
    const first = await set(startDay(2));
    expect(await refusal(set(startDay(0), first.recordId))).toBe("books_start_not_future");
    expect(await rows()).toHaveLength(1);
  });

  it("is fixed once its day has begun anywhere, and later; the same day is still a harmless repeat", async () => {
    if (skipped()) return;
    const id = await recorded(startDay(0));
    expect(await service().read(t.tenantId)).toMatchObject({ startDate: startDay(0), fixed: true });
    expect(await refusal(set(startDay(9), id))).toBe("books_start_fixed");
    expect((await set(startDay(0), id)).recordId).toBe(id);
    expect(await rows()).toHaveLength(1);
  });

  it("refuses a stale token, and another tenant sees nothing", async () => {
    if (skipped()) return;
    expect(await refusal(set(startDay(3), randomUUID()))).toBe("books_start_conflict");
    const first = await set(startDay(3));
    expect(await refusal(set(startDay(4)))).toBe("books_start_conflict");
    const other = await seedReadyTenant(admin);
    expect((await service().read(other.tenantId)).recordId).toBeNull();
    expect((await service().read(t.tenantId)).recordId).toBe(first.recordId);
  });
});

describe("the conditions", () => {
  /** Make one thing wrong. `blocks`: it also stops a move. */
  const CASES: readonly (readonly [code: string, blocks: boolean, arrange: () => Promise<unknown>])[] = [
    ["erp_history_exists", true, async () => void (erp.facts = { ...READY_FACTS, history: "present" })],
    ["erp_history_unknown", false, async () => void (erp.facts = { ...READY_FACTS, history: "unknown" })],
    ["erp_immutable_ledger_on", false, async () => void (erp.facts = { ...READY_FACTS, immutableLedger: true })],
    ["connector_update_needed", false, async () => void (erp.facts = { ...READY_FACTS, emptyBooksCheck: false })],
    ["connector_update_needed", false, async () => void (erp.facts = { ...READY_FACTS, immutableLedger: null })],
    ["fiscal_year_missing", true, async () => void (erp.facts = { ...READY_FACTS, fiscalYear: "missing" })],
    ["fiscal_year_unknown", false, async () => void (erp.facts = { ...READY_FACTS, fiscalYear: "unknown" })],
    ["erp_document_exists", true, () => posting("permanently_rejected", "reconciliation_required")],
    ["erp_document_exists", true, () => posting("permanently_rejected", "retry_budget_exhausted")],
    ["sale_effects_on", true, () => settings("sale_effects_activated_at, sale_effects_activated_by", "now(), $2")],
    ["tracked_selling_on", true, () => settings("tracked_selling_enabled, tracked_selling_changed_at, tracked_selling_changed_by", "true, now(), $2")],
    ["no_stores", false, () => admin.query(`UPDATE stores SET deleted_at = now() WHERE id = $1`, [t.storeId])],
    ["store_unmapped", false, () => admin.query(`UPDATE erpnext_warehouse_map SET retired_at = now() WHERE store_id = $1`, [t.storeId])],
    ["store_time_zone_differs", false, () => health(`site_timezone = 'Asia/Dubai'`)],
    ["store_time_zone_differs", false, () => health(`site_timezone = NULL, site_timezone_reported_at = NULL, site_timezone_since = NULL`)],
    ["opening_kinds_not_accepted", false, () => health(`accepted_work_item_kinds = array_remove(accepted_work_item_kinds, 'opening_ledger')`)],
    [
      "connector_not_single",
      false,
      () =>
        admin.query(
          `INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by)
           VALUES (gen_random_uuid(), $1, 'Second', 'second.test', 'staging', $2)`,
          [t.tenantId, t.actorId],
        ),
    ],
    ["connector_version_unlisted", false, () => health(`accepted_work_item_kinds = array_remove(accepted_work_item_kinds, 'purchase_return')`)],
    ["connector_not_seen", false, () => health(`last_seen_at = now() - interval '1 hour'`)],
    ["erp_back_dated_role_unverified", false, () => health(`back_dated_role_status = 'missing'`)],
    [
      "supplier_balance_not_read",
      false,
      () => admin.query(`UPDATE erpnext_supplier_balance_requests SET requested_at = now() - interval '1 hour' WHERE tenant_id = $1`, [t.tenantId]),
    ],
    ["documents_dated_from_start", true, () => sale(startDay(30))],
  ];

  it.each(CASES)("%s refuses a first date (also a move: %s)", async (code, blocks, arrange) => {
    if (skipped()) return;
    await arrange();
    expect(await refusal(set(startDay(7)))).toBe(`${UNMET}: ${code}`);
    expect(await rows()).toEqual([]);
    const id = await recorded(startDay(20));
    const move = set(startDay(7), id);
    if (blocks) expect(await refusal(move)).toBe(`${UNMET}: ${code}`);
    else expect((await move).startDate).toBe(startDay(7));
  });

  it("counts a return and a void dated ahead too", async () => {
    if (skipped()) return;
    const saleId = await sale("2026-05-01");
    const common = [saleId, t.tenantId, t.storeId, startDay(30), t.actorId];
    await admin.query(
      `INSERT INTO sale_returns (sale_id, tenant_id, store_id, return_seq, business_date, currency_code, return_total,
                                 source_system, external_id, payload_hash, created_by)
       VALUES ($1, $2, $3, 1, $4, 'EGP', 5, 'pos', 'ret-1', repeat('c', 64), $5)`,
      common,
    );
    await admin.query(
      `INSERT INTO sale_voids (sale_id, tenant_id, store_id, business_date, source_system, external_id, payload_hash, created_by)
       VALUES ($1, $2, $3, $4, 'pos', 'void-1', repeat('c', 64), $5)`,
      common,
    );
    const err: unknown = await set(startDay(7)).catch((e: unknown) => e);
    expect((err as BooksStartRefusedError).details?.documentsFromStart).toBe(2);
  });

  it("a pending document stops both only once an attempt to post it has failed", async () => {
    if (skipped()) return;
    await posting("pending", null);
    const first = await set(startDay(7));
    await admin.query(`UPDATE erpnext_posting_status SET retry_count = 1 WHERE tenant_id = $1`, [t.tenantId]);
    expect(await refusal(set(startDay(8), first.recordId))).toBe(`${UNMET}: erp_document_exists`);
  });

  it("a posted document stops both; a sale ERPNext never received (an unmapped product) stops neither", async () => {
    if (skipped()) return;
    await posting("permanently_rejected", "unmapped_item");
    const first = await set(startDay(7));
    await admin.query(
      `UPDATE erpnext_posting_status SET status = 'posted', rejection_category = NULL, document_ref = 'SINV-1' WHERE tenant_id = $1`,
      [t.tenantId],
    );
    expect(await refusal(set(startDay(8), first.recordId))).toBe(`${UNMET}: erp_document_exists`);
  });

  it("counts documents from the EARLIER of the old and the new date on a move, and only from the date itself", async () => {
    if (skipped()) return;
    await sale(startDay(9));
    const first = await set(startDay(10));
    expect(await refusal(set(startDay(9), first.recordId))).toBe(`${UNMET}: documents_dated_from_start`);
    await sale(startDay(10));
    const err: unknown = await set(startDay(12), first.recordId).catch((e: unknown) => e);
    expect((err as BooksStartRefusedError).details).toEqual({
      unmet: [{ code: "documents_dated_from_start", blocksMove: true }],
      documentsFromStart: 1,
    });
  });

  it("a second registration still counts for 15 minutes after it is disabled: its answers are still in use", async () => {
    if (skipped()) return;
    await admin.query(
      `INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by, disabled_at, disabled_by)
       VALUES (gen_random_uuid(), $1, 'Old', 'old.test', 'staging', $2, now() - interval '14 minutes', $2)`,
      [t.tenantId, t.actorId],
    );
    expect(await refusal(set(startDay(7)))).toBe(`${UNMET}: connector_not_single`);
    await admin.query(`UPDATE connector_registration SET disabled_at = now() - interval '16 minutes' WHERE tenant_id = $1 AND disabled_at IS NOT NULL`, [t.tenantId]);
    expect((await set(startDay(7))).startDate).toBe(startDay(7));
  });

  it("an existing opening batch, a failed one included, stops both", async () => {
    if (skipped()) return;
    await submit(batch());
    await admin.query(
      `UPDATE erpnext_posting_status SET status = 'permanently_rejected', rejection_category = 'validation' WHERE tenant_id = $1`,
      [t.tenantId],
    );
    expect(await refusal(set(startDay(7)))).toBe(`${UNMET}: opening_batch_exists`);
    const id = await recorded(startDay(20));
    expect(await refusal(set(startDay(7), id))).toBe(`${UNMET}: opening_batch_exists`);
  });
});

describe("two writers", () => {
  it("one of two owners at once wins, the other is told to reload", async () => {
    if (skipped()) return;
    const results = await Promise.allSettled([set(startDay(6)), set(startDay(7))]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const lost = results.find((r): r is PromiseRejectedResult => r.status === "rejected")!;
    expect((lost.reason as BooksStartRefusedError).code).toBe("books_start_conflict");
    expect(await rows()).toHaveLength(1);
  });

  it("takes the purchasing, feed and stock settings locks in that order, and reads the clock only then", async () => {
    if (skipped()) return;
    const query = jest.spyOn(Client.prototype, "query");
    try {
      await set(startDay(6));
      const markers = ["tenant_purchasing_settings:", POSTING_FEED_LOCK_NAMESPACE, "tenant_inventory_settings:", "SELECT clock_timestamp() AS now"];
      const steps = (query.mock.calls as unknown[][])
        .map((call) => markers.find((m) => JSON.stringify(call.slice(0, 2)).includes(m)))
        .filter((m) => m !== undefined);
      expect(steps.slice(0, 4)).toEqual(markers);
    } finally {
      query.mockRestore();
    }
  });

  const LOCKS: readonly (readonly [string, (c: PoolClient) => Promise<unknown>])[] = [
    ["a purchase being recorded", (c) => lockPurchasingSettings(c, t.tenantId, "shared")],
    ["the posting feed sequence", (c) => lockPostingFeedSequence(c, t.tenantId)],
    ["the stock switches", (c) => lockInventorySettingsExclusive(c, t.tenantId)],
  ];
  it.each(LOCKS)("waits for %s", async (_name, lock) => {
    if (skipped()) return;
    let done = false;
    let work: Promise<BooksStartBody> | undefined;
    await runWithTenantContext(env!.app, { tenantId: t.tenantId, isPlatformAdmin: false }, async (client) => {
      await lock(client);
      work = set(startDay(6)).finally(() => (done = true));
      await new Promise((r) => setTimeout(r, 400));
      expect(done).toBe(false);
    });
    expect((await work!).startDate).toBe(startDay(6));
  });
});

describe("the opening submit", () => {
  const invoice = (postingDate: string) => ({
    partyId: randomUUID(),
    legacyInvoiceNumber: "OLD-1",
    postingDate,
    dueDate: "2026-06-01",
    outstandingAmount: "10",
  });

  it("must use the recorded date, with every opening invoice older than it", async () => {
    if (skipped()) return;
    await recorded("2026-05-02");
    await expect(submit(batch())).rejects.toMatchObject({ code: "books_start_mismatch", status: 409 });
    const ok = { cutoverDate: "2026-05-02" };
    expect(await refusal(submit(batch({ ...ok, receivables: [invoice("2026-05-02")] })))).toBe("validation_error");
    expect(await refusal(submit(batch({ ...ok, payables: [invoice("2026-05-02")] })))).toBe("validation_error");
    await expect(submit(batch(ok))).resolves.toMatchObject({ status: "submitted", cutoverDate: "2026-05-02" });
  });

  it("without a recorded date names its own, and an invoice may be dated on it, as before", async () => {
    if (skipped()) return;
    const supplier = invoice("2026-05-01");
    await admin.query(`INSERT INTO suppliers (id, tenant_id, name, created_by) VALUES ($1, $2, 'S', $3)`, [
      supplier.partyId,
      t.tenantId,
      t.actorId,
    ]);
    const body = batch({
      payables: [supplier],
      journalLines: [{ accountRef: "Cash", debit: "10", credit: "0" }],
    });
    await expect(submit(body)).resolves.toMatchObject({ status: "submitted", cutoverDate: "2026-05-01" });
  });
});
