/**
 * RTV-87 — what ERPNext says about the books, from the supplier balance report to the start date's conditions, against
 * real Postgres as the app role. ERPNext is played by the test, through the real feed service.
 *
 * Proven: both tables of the design (a problem holds at any age, a good answer for 15 minutes from the REQUEST); a
 * failed report carries the answer; a report without it, or a late one of an older request, does not replace it; the
 * clean-up keeps it; another tenant sees nothing; the shipped reader decides a first date and a move.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import { runWithTenantContext } from "@data-pulse-2/db";
import { Pool, type PoolClient } from "pg";

import { ERP_BOOKS_READER, judgeErpBooks } from "../../src/books-cutover/books-start.erp-reader";
import { BooksStartRefusedError, BooksStartService } from "../../src/books-cutover/books-start.service";
import type { BooksStartErpFacts } from "../../src/books-cutover/books-start.settings";
import { requestSupplierBalanceReading } from "../../src/erp-sync";
import type { SupplierBalanceReport } from "../../src/erp-sync/erpnext-supplier-balance/dto/supplier-balance.dto";
import { ErpnextSupplierBalanceService } from "../../src/erp-sync/erpnext-supplier-balance/erpnext-supplier-balance.service";
import { startPgEnvOrSkip } from "../_helpers/device-module-app";
import { stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import { seedReadyTenant, startDay, type ReadyTenant } from "./__support__/ready-tenant";

type Books = NonNullable<SupplierBalanceReport["books"]>;

const Y2027 = { startDate: "2027-01-01", endDate: "2027-12-31" };
const Y2029 = { startDate: "2029-01-01", endDate: "2029-12-31" };
const DAY = "2027-06-01";

describe("judgeErpBooks", () => {
  const judge = (history: Books["history"], fresh: boolean, date: string | null, fiscalYears = [Y2027, Y2029]): BooksStartErpFacts =>
    judgeErpBooks({ history, fresh, fiscalYears, immutableLedger: null, emptyBooksCheck: null }, date === null ? [] : [date]);

  it.each([
    ["present", true, "present"],
    ["present", false, "present"],
    ["none", true, "none"],
    ["none", false, "unknown"],
  ] as const)("history %s, recent: %s, is %s", (history, fresh, expected) => {
    expect(judge(history, fresh, DAY).history).toBe(expected);
    expect(judge(history, fresh, null).history).toBe(expected);
  });

  it.each([
    [DAY, true, "exists"],
    [DAY, false, "unknown"],
    ["2027-01-01", true, "exists"],
    ["2027-12-31", true, "exists"],
    ["2026-12-31", true, "missing"],
    ["2028-01-01", true, "missing"],
    ["2028-12-31", false, "missing"],
  ])("a year for %s, recent: %s, %s", (date, fresh, expected) => {
    expect(judge("none", fresh, date).fiscalYear).toBe(expected);
  });

  it("no years is missing, a year that ends before it starts covers nothing, and no report is unknown", () => {
    expect(judge("none", true, DAY, []).fiscalYear).toBe("missing");
    expect(judge("none", true, DAY, [{ startDate: "2027-12-31", endDate: "2027-01-01" }]).fiscalYear).toBe("missing");
    expect(judgeErpBooks(null, [DAY])).toMatchObject({ history: "unknown", fiscalYear: "unknown" });
  });

  it("RTV-92: names every day without a year, and a Connector that did not say it can check empty books can not", () => {
    const report = { history: "none", fresh: true, fiscalYears: [Y2027], immutableLedger: null, emptyBooksCheck: null } as const;
    expect(judgeErpBooks(report, ["2025-03-01", DAY, "2028-01-01"])).toEqual({
      history: "none",
      fiscalYear: "missing",
      uncoveredDays: ["2025-03-01", "2028-01-01"],
      immutableLedger: null,
      emptyBooksCheck: false,
    });
    expect(judgeErpBooks({ ...report, immutableLedger: true, emptyBooksCheck: true }, [DAY])).toMatchObject({ immutableLedger: true, emptyBooksCheck: true });
    expect(judgeErpBooks(null, [DAY]).emptyBooksCheck).toBeNull();
  });
});

let env: PgTestEnv | null = null;
let admin: Pool;
let t: ReadyTenant;
const skipped = (): boolean => env === null;

beforeAll(async () => {
  env = await startPgEnvOrSkip("RTV-87 books reader");
  if (env !== null) admin = new Pool({ connectionString: env.adminUri });
}, 120_000);
afterAll(async () => {
  await admin?.end();
  if (env) await stopPgEnv(env);
});
beforeEach(async () => {
  if (!skipped()) t = await seedReadyTenant(admin);
});

const inTenant = <T>(work: (c: PoolClient) => Promise<T>, tenantId = t.tenantId): Promise<T> =>
  runWithTenantContext(env!.app, { tenantId, isPlatformAdmin: false }, work);
const facts = (date: string | null = DAY, tenantId = t.tenantId): Promise<BooksStartErpFacts> =>
  inTenant((c) => ERP_BOOKS_READER.read(c, tenantId, date === null ? [] : [date]), tenantId);
const feed = (): ErpnextSupplierBalanceService => new ErpnextSupplierBalanceService(env!.app);

async function open(): Promise<string> {
  await inTenant((c) => requestSupplierBalanceReading(c, t.tenantId, "EGP"));
  const [wanted] = await feed().pull(t.tenantId);
  expect(wanted).toMatchObject({ includeBooks: true, includeBooksChecks: true });
  return wanted!.requestRef;
}
const withBooks = (books?: Books): { books?: Books } => (books === undefined ? {} : { books });
const complete = (ref: string, books?: Books) =>
  feed().report(t.tenantId, ref, {
    outcome: "completed",
    currencyCode: "EGP",
    readAt: new Date().toISOString(),
    openDocuments: [],
    cancelledDocuments: [],
    suppliers: [],
    ...withBooks(books),
  });
const fail = (ref: string, books?: Books) =>
  feed().report(t.tenantId, ref, { outcome: "failed", failureCode: "result_too_large", observedAt: new Date().toISOString(), ...withBooks(books) });
const age = (interval: string): Promise<unknown> =>
  admin.query(
    `UPDATE erpnext_supplier_balance_requests
        SET requested_at = requested_at - $2::interval, expires_at = expires_at - $2::interval WHERE tenant_id = $1`,
    [t.tenantId, interval],
  );

const CLEAN: Books = { history: "none", fiscalYears: [Y2027] };
const CHECKS = { immutableLedger: false, emptyBooksCheck: true };

describe("the answer on the supplier balance report", () => {
  it("counts from the request, for 15 minutes; a problem in it holds after that", async () => {
    if (skipped()) return;
    expect(await facts()).toMatchObject({ history: "unknown", fiscalYear: "unknown" });
    await complete(await open(), CLEAN);
    expect(await facts()).toMatchObject({ history: "none", fiscalYear: "exists" });
    expect(await facts("2028-01-01")).toMatchObject({ history: "none", fiscalYear: "missing" });
    await age("14 minutes 50 seconds");
    expect(await facts()).toMatchObject({ history: "none", fiscalYear: "exists" });
    await age("11 seconds");
    expect(await facts()).toMatchObject({ history: "unknown", fiscalYear: "unknown" });
    expect(await facts("2028-01-01")).toMatchObject({ history: "unknown", fiscalYear: "missing" });
    await complete(await open(), { history: "present", fiscalYears: [] });
    await age("2 days");
    expect(await facts()).toMatchObject({ history: "present", fiscalYear: "missing" });
  });

  it("RTV-92: carries the two checks of a newer Connector, and none of an older one", async () => {
    if (skipped()) return;
    await complete(await open(), CLEAN);
    expect(await facts()).toMatchObject({ immutableLedger: null, emptyBooksCheck: false });
    await complete(await open(), { ...CLEAN, ...CHECKS });
    expect(await facts()).toMatchObject(CHECKS);
  });

  it("comes with a failed report too, and is not another tenant's", async () => {
    if (skipped()) return;
    expect((await fail(await open(), CLEAN)).view.applied).toBe(false);
    expect(await facts()).toMatchObject({ history: "none", fiscalYear: "exists" });
    const other = await seedReadyTenant(admin);
    expect(await facts(DAY, other.tenantId)).toMatchObject({ history: "unknown", fiscalYear: "unknown" });
    // Even asked for by name, another tenant's answer is not there.
    expect(await inTenant((c) => ERP_BOOKS_READER.read(c, t.tenantId, [DAY]), other.tenantId)).toMatchObject({ history: "unknown", fiscalYear: "unknown" });
  });

  it("is kept when a later report has none, and when an older request is answered late", async () => {
    if (skipped()) return;
    const late = await open();
    await age("6 minutes");
    await complete(await open(), { history: "present", fiscalYears: [Y2027] });
    await complete(late, CLEAN);
    expect((await facts()).history).toBe("present");
    await complete(await open());
    expect((await facts()).history).toBe("present");
  });

  it("outlives the weekly clean-up, which still removes the others", async () => {
    if (skipped()) return;
    await fail(await open(), CLEAN);
    await fail(await open(), { history: "present", fiscalYears: [] });
    await age("8 days");
    await complete(await open());
    await open();
    expect((await facts()).history).toBe("present");
    const kept = await admin.query(`SELECT books_history AS h FROM erpnext_supplier_balance_requests WHERE tenant_id = $1 AND books_history IS NOT NULL`, [t.tenantId]);
    expect(kept.rows).toEqual([{ h: "present" }]);
  });
});

describe("the start date with the shipped reader", () => {
  const set = (startDate: string, expectedRecordId: string | null = null) =>
    new BooksStartService(env!.app, true, ERP_BOOKS_READER).set({ tenantId: t.tenantId, actorUserId: t.actorId, requestId: null, startDate, expectedRecordId });
  const refused = async (work: Promise<unknown>): Promise<string[]> => {
    const err: unknown = await work.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(BooksStartRefusedError);
    return (err as BooksStartRefusedError).details!.unmet.map((u) => u.code);
  };
  const covering = { startDate: "2020-01-01", endDate: "2099-12-31" };

  it("a first date needs a recent good answer; a move only that no problem is known", async () => {
    if (skipped()) return;
    expect(await refused(set(startDay(7)))).toEqual(["erp_history_unknown", "fiscal_year_unknown"]);
    await complete(await open(), { history: "none", fiscalYears: [covering], ...CHECKS });
    const first = await set(startDay(7));
    await age("1 hour");
    const moved = await set(startDay(8), first.recordId);
    expect(moved.startDate).toBe(startDay(8));
    expect(moved.unmet.map((u) => u.code)).toContain("erp_history_unknown");
    await complete(await open(), { history: "present", fiscalYears: [] });
    await age("1 hour");
    expect(await refused(set(startDay(9), moved.recordId))).toEqual(["erp_history_exists", "fiscal_year_missing"]);
  });
});
