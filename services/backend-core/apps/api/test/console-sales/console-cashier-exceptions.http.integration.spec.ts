/**
 * RT-1837 — the per-cashier exception summary and the `operator_user_id` drill-down over HTTP against real Postgres
 * (Testcontainers, every migration, the NOBYPASSRLS `app_test` pool) and the real `ConsoleSalesModule`
 * (`SessionOnlyAdminGuard`, `TenantContextGuard`, `RolesGuard`, `MembershipRepository`). Only cookie authentication is
 * faked (the RT-192 / RT-562 header pattern).
 *
 *   GET /api/v1/cashier-exceptions/summary  consoleGetCashierExceptionSummary
 *   GET /api/v1/sales?operator_user_id=…    consoleListSales (1.5.0-draft filter)
 *
 * What this proves (RT-1837 acceptance), against the hand-checkable fixture `console-cashier-exceptions-fixture.ts`:
 *   - exact counts and attribution (sales excluding voided, voids by requester with the legacy fallback, returns,
 *     manual discounts, approvals without recovery and by Cairo local date, forced closes by the opener, variance by
 *     the closer and currency);
 *   - a low sample gives a null rate; an operator with no sale is present with null rates; a zero denominator is null;
 *   - the store median is taken over eligible operators only (even and odd counts);
 *   - store_manager narrowing, a store outside the scope and another tenant's store are the non-disclosing 404;
 *     a refused role is 404 and a bearer 401; the 92-day bound; paging and foreign cursors;
 *   - the audit event after a 200 only, with no figure and no operator id;
 *   - the drill-down filter returns only that operator's sales and keeps the store scope;
 *   - every 200 and error body validates against the contract.
 *
 * Docker policy (`console-http-harness.ts`): HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import type { ValidateFunction } from "ajv";
import type request from "supertest";

import { STORE_A_X, STORE_A_Y, STORE_B_X } from "../catalog/__support__/isolation-harness";
import { SES_OWNER_ALL, SES_OWNER_SPEC } from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import { MARCH, OP_A, OP_B, OP_BT, OP_C, OP_D, OP_E, seedCashierExceptionsFixture } from "./__support__/console-cashier-exceptions-fixture";
import { DASHBOARD_TOKEN, SES_MANAGER, SES_MANAGER_ACTIVE, SES_STAFF } from "./__support__/console-sales-fixture";
import { expectValid, useConsoleHttpHarness, type Query } from "./__support__/console-http-harness";

const PATH = "/api/v1/cashier-exceptions/summary";
const CONTRACT_ID = "console-cashier-exceptions.openapi";
const NOT_FOUND = { code: "not_found", message: "Not Found" };

interface Rate {
  numerator: number;
  denominator: number;
  rate: string | null;
  state: string;
}
interface OperatorRow {
  storeRef: string;
  operatorUserRef: string;
  receivedSales: number;
  voids: number;
  returnsProcessed: number;
  discountedSales: number;
  manualDiscountLines: number;
  managerApprovals: number;
  forcedCloses: number;
  shiftsClosed: number;
  countedCloses: number;
  closesWithVariance: number;
  absVarianceByCurrency: Array<{ currencyCode: string; closes: number; closesWithVariance: number; absVariance: string }>;
  sampleState: string;
  rates: Record<string, Rate>;
}
interface StoreRef {
  storeRef: string;
  storeTimezone: string;
  operatorCount: number;
  eligibleOperators: number;
  medians: Record<string, { median: string | null; eligibleOperators: number }>;
}
interface Summary {
  scope: string;
  storeRef: string | null;
  from: string;
  to: string;
  asOf: string;
  completeness: string;
  sampleFloor: number;
  gaps: string[];
  stores: StoreRef[];
  operators: OperatorRow[];
  nextCursor: string | null;
}

const http = useConsoleHttpHarness({ label: "RT-1837 cashier exceptions", contractId: CONTRACT_ID, seed: seedCashierExceptionsFixture });
let summarySchema: ValidateFunction;
let errorSchema: ValidateFunction;

beforeAll(() => {
  summarySchema = http.schema("CashierExceptionSummary");
  errorSchema = http.schema("Error");
});

const skip = (): boolean => http.skip();
const get = (session: string | null, query: Query | string = {}): request.Test => http.get(PATH, session, query);

async function summary(session: string, query: Query): Promise<Summary> {
  const res = await get(session, query);
  if (res.status !== 200) throw new Error(`summary ${res.status}: ${JSON.stringify(res.body)}`);
  expect(res.headers["cache-control"]).toBe("no-store");
  expectValid(summarySchema, res.body);
  return res.body as Summary;
}

function expectNotFound(res: request.Response): void {
  expect(res.status).toBe(404);
  expectValid(errorSchema, res.body);
  expect({ ...res.body.error, request_id: undefined }).toEqual({ ...NOT_FOUND, request_id: undefined });
}

function op(s: Summary, storeRef: string, operator: string): OperatorRow {
  const found = s.operators.find((o) => o.storeRef === storeRef && o.operatorUserRef === operator);
  if (!found) throw new Error(`no row ${storeRef} / ${operator}`);
  return found;
}

function storeOf(s: Summary, storeRef: string): StoreRef {
  const found = s.stores.find((x) => x.storeRef === storeRef);
  if (!found) throw new Error(`no store ${storeRef}`);
  return found;
}

const ok = (numerator: number, denominator: number, rate: string): Rate => ({ numerator, denominator, rate, state: "ok" });
const none = (numerator: number, denominator: number): Rate => ({ numerator, denominator, rate: null, state: "insufficient_sample" });

describe("RT-1837 cashier exceptions — figures of one store", () => {
  it("states the scope, the range, asOf, completeness, the floor and the gaps", async () => {
    if (skip()) return;
    const s = await summary(SES_OWNER_ALL, { store_id: STORE_A_X, ...MARCH });
    expect(s).toMatchObject({ scope: "store", storeRef: STORE_A_X, ...MARCH, completeness: "received_only", sampleFloor: 30, nextCursor: null });
    expect(s.gaps).toEqual(["unsynced_till_facts", "manual_discounts_provenance", "manager_approvals_provenance"]);
    expect(s.operators.map((o) => o.operatorUserRef)).toEqual([OP_A, OP_B, OP_C, OP_D]);
    expect(s.operators.every((o) => o.storeRef === STORE_A_X)).toBe(true);
  });

  it("OP_A: exact counts and attribution, every rate shown", async () => {
    if (skip()) return;
    const a = op(await summary(SES_OWNER_ALL, { store_id: STORE_A_X, ...MARCH }), STORE_A_X, OP_A);
    expect(a).toMatchObject({
      receivedSales: 40,
      voids: 2,
      returnsProcessed: 2,
      discountedSales: 4,
      manualDiscountLines: 5,
      managerApprovals: 3,
      forcedCloses: 1,
      shiftsClosed: 2,
      countedCloses: 1,
      closesWithVariance: 1,
      sampleState: "ok",
    });
    expect(a.absVarianceByCurrency).toEqual([{ currencyCode: "EGP", closes: 1, closesWithVariance: 1, absVariance: "12.5000" }]);
    expect(a.rates).toEqual({
      voids: ok(2, 40, "0.0500"),
      returnsProcessed: ok(2, 40, "0.0500"),
      discountedSales: ok(4, 40, "0.1000"),
      managerApprovals: ok(3, 40, "0.0750"),
      forcedCloses: ok(1, 2, "0.5000"),
      closesWithVariance: ok(1, 1, "1.0000"),
    });
  });

  it("OP_B: exactly the floor; the legacy void counts for its recorder; forced close by the opener; no counted close → null", async () => {
    if (skip()) return;
    const b = op(await summary(SES_OWNER_ALL, { store_id: STORE_A_X, ...MARCH }), STORE_A_X, OP_B);
    expect(b).toMatchObject({ receivedSales: 30, voids: 3, forcedCloses: 1, shiftsClosed: 1, countedCloses: 0, sampleState: "ok" });
    expect(b.absVarianceByCurrency).toEqual([]);
    expect(b.rates["voids"]).toEqual(ok(3, 30, "0.1000"));
    expect(b.rates["forcedCloses"]).toEqual(ok(1, 1, "1.0000"));
    expect(b.rates["closesWithVariance"]).toEqual(none(0, 0));
  });

  it("OP_C: a low sample (29) gives null rates; the variance goes to the closer", async () => {
    if (skip()) return;
    const c = op(await summary(SES_OWNER_ALL, { store_id: STORE_A_X, ...MARCH }), STORE_A_X, OP_C);
    expect(c).toMatchObject({ receivedSales: 29, voids: 1, forcedCloses: 0, countedCloses: 1, closesWithVariance: 1, sampleState: "insufficient_sample" });
    expect(c.absVarianceByCurrency).toEqual([{ currencyCode: "EGP", closes: 1, closesWithVariance: 1, absVariance: "5.0000" }]);
    expect(c.rates["voids"]).toEqual(none(1, 29));
    expect(c.rates["closesWithVariance"]).toEqual(none(1, 1));
    for (const rate of Object.values(c.rates)) expect(rate.rate).toBeNull();
  });

  it("OP_D: an operator with no sale is present with every rate null", async () => {
    if (skip()) return;
    const d = op(await summary(SES_OWNER_ALL, { store_id: STORE_A_X, ...MARCH }), STORE_A_X, OP_D);
    expect(d).toMatchObject({ receivedSales: 0, voids: 1, sampleState: "insufficient_sample" });
    expect(d.rates["voids"]).toEqual(none(1, 0));
    for (const rate of Object.values(d.rates)) expect(rate).toMatchObject({ rate: null, state: "insufficient_sample" });
  });

  it("takes each store median over the eligible operators only (OP_A, OP_B; even count)", async () => {
    if (skip()) return;
    const x = storeOf(await summary(SES_OWNER_ALL, { store_id: STORE_A_X, ...MARCH }), STORE_A_X);
    expect(x).toMatchObject({ storeTimezone: "Africa/Cairo", operatorCount: 4, eligibleOperators: 2 });
    expect(x.medians).toEqual({
      voids: { median: "0.0750", eligibleOperators: 2 },
      returnsProcessed: { median: "0.0250", eligibleOperators: 2 },
      discountedSales: { median: "0.0500", eligibleOperators: 2 },
      managerApprovals: { median: "0.0375", eligibleOperators: 2 },
      forcedCloses: { median: "0.7500", eligibleOperators: 2 },
      // OP_B has no counted close and OP_C (who has) is below the floor: only OP_A.
      closesWithVariance: { median: "1.0000", eligibleOperators: 1 },
    });
  });

  it("takes the middle value for an odd count (STORE_A_Y: 0.0000, 0.1000, 0.2000)", async () => {
    if (skip()) return;
    const s = await summary(SES_OWNER_ALL, { store_id: STORE_A_Y, ...MARCH });
    expect(s.operators.map((o) => [o.operatorUserRef, o.rates["voids"]!.rate])).toEqual([
      [OP_A, "0.1000"],
      [OP_B, "0.2000"],
      [OP_E, "0.0000"],
    ]);
    expect(storeOf(s, STORE_A_Y).medians["voids"]).toEqual({ median: "0.1000", eligibleOperators: 3 });
    expect(storeOf(s, STORE_A_Y).medians["forcedCloses"]).toEqual({ median: null, eligibleOperators: 0 });
  });

  it("OP_E: sales without recorded discount provenance count 0, and the read states that a 0 may be unrecorded", async () => {
    if (skip()) return;
    const s = await summary(SES_OWNER_ALL, { store_id: STORE_A_Y, ...MARCH });
    const e = op(s, STORE_A_Y, OP_E);
    // Every OP_E line has discount_kind NULL ("no manual discount" or "not recorded", indistinguishable) and no
    // approval was synced: the counts are 0 over received facts, and the gaps say so on every read.
    expect(e).toMatchObject({ receivedSales: 30, discountedSales: 0, manualDiscountLines: 0, managerApprovals: 0 });
    expect(e.rates["discountedSales"]).toEqual(ok(0, 30, "0.0000"));
    expect(s.gaps).toEqual(expect.arrayContaining(["manual_discounts_provenance", "manager_approvals_provenance"]));
  });

  it("counts nothing outside the range (February facts, the Cairo 04-01 approval)", async () => {
    if (skip()) return;
    const s = await summary(SES_OWNER_ALL, { store_id: STORE_A_X, from: "2027-02-01", to: "2027-02-28" });
    // The 2027-02-28T22:30Z approval is Cairo 03-01; OP_A's February sale and its 02-28 void are in.
    expect(s.operators.map((o) => [o.operatorUserRef, o.receivedSales, o.voids, o.managerApprovals])).toEqual([[OP_A, 0, 1, 0]]);
  });

  it("never exposes a name: rows carry user ids only", async () => {
    if (skip()) return;
    const s = await summary(SES_OWNER_ALL, MARCH);
    expect(JSON.stringify(s)).not.toMatch(/displayName|rt1837-|@example/);
  });
});

describe("RT-1837 cashier exceptions — scope and isolation", () => {
  it("an all-in-scope owner reads both stores and never another tenant's operator", async () => {
    if (skip()) return;
    const s = await summary(SES_OWNER_ALL, MARCH);
    expect(s.scope).toBe("all_in_scope");
    expect(new Set(s.operators.map((o) => o.storeRef))).toEqual(new Set([STORE_A_X, STORE_A_Y]));
    expect(s.operators.map((o) => o.operatorUserRef)).not.toContain(OP_BT);
    expect(s.stores.map((x) => x.storeRef).sort()).toEqual([STORE_A_X, STORE_A_Y].sort());
  });

  it("a store_manager with an active store is narrowed to it (Y)", async () => {
    if (skip()) return;
    const s = await summary(SES_MANAGER_ACTIVE, MARCH);
    expect(new Set(s.operators.map((o) => o.storeRef))).toEqual(new Set([STORE_A_Y]));
    expectNotFound(await get(SES_MANAGER_ACTIVE, { store_id: STORE_A_X, ...MARCH }));
    const both = await summary(SES_MANAGER, MARCH);
    expect(new Set(both.operators.map((o) => o.storeRef))).toEqual(new Set([STORE_A_X, STORE_A_Y]));
  });

  it("a store outside the caller's scope is the non-disclosing 404", async () => {
    if (skip()) return;
    expectNotFound(await get(SES_OWNER_SPEC, { store_id: STORE_A_Y, ...MARCH }));
    const spec = await summary(SES_OWNER_SPEC, MARCH);
    expect(new Set(spec.operators.map((o) => o.storeRef))).toEqual(new Set([STORE_A_X]));
  });

  it("another tenant's store and an absent store are the same 404", async () => {
    if (skip()) return;
    expectNotFound(await get(SES_OWNER_ALL, { store_id: STORE_B_X, ...MARCH }));
    expectNotFound(await get(SES_OWNER_ALL, { store_id: "0a000000-0000-7000-8000-0000001837ff", ...MARCH }));
  });

  it("a refused role is 404 for any input; a bearer is 401", async () => {
    if (skip()) return;
    expectNotFound(await get(SES_STAFF, MARCH));
    expectNotFound(await get(SES_STAFF, { from: "nope" }));
    const bearer = await http.get(PATH, null, MARCH).set("authorization", `Bearer ${DASHBOARD_TOKEN}`);
    expect(bearer.status).toBe(401);
  });
});

describe("RT-1837 cashier exceptions — bounds and paging", () => {
  it("accepts 92 business days and refuses 93, a reversed range and an unknown key", async () => {
    if (skip()) return;
    expect((await get(SES_OWNER_ALL, { from: "2027-01-01", to: "2027-04-02" })).status).toBe(200);
    for (const q of [{ from: "2027-01-01", to: "2027-04-03" }, { from: "2027-03-02", to: "2027-03-01" }, { ...MARCH, tenant_id: STORE_A_X }]) {
      const res = await get(SES_OWNER_ALL, q);
      expect(res.status).toBe(400);
      expectValid(errorSchema, res.body);
      expect(res.body.error.code).toBe("validation_error");
    }
  });

  it("walks every row in pages of 2, in store/operator order, with medians over the whole store", async () => {
    if (skip()) return;
    const full = await summary(SES_OWNER_ALL, MARCH);
    const rows: OperatorRow[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Summary = await summary(SES_OWNER_ALL, { ...MARCH, page_size: 2, ...(cursor === null ? {} : { cursor }) });
      expect(page.operators.length).toBeLessThanOrEqual(2);
      for (const st of page.stores) expect(st).toEqual(storeOf(full, st.storeRef));
      expect(new Set(page.stores.map((x) => x.storeRef))).toEqual(new Set(page.operators.map((o) => o.storeRef)));
      rows.push(...page.operators);
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 10);
    expect(rows).toEqual(full.operators);
    expect(full.operators).toHaveLength(7);
    expect(pages).toBe(4);
  });

  it("refuses a cursor reused with another range or page size", async () => {
    if (skip()) return;
    const first = await summary(SES_OWNER_ALL, { ...MARCH, page_size: 2 });
    for (const q of [{ from: "2027-03-02", to: MARCH.to, page_size: 2 }, { ...MARCH, page_size: 3 }]) {
      const res = await get(SES_OWNER_ALL, { ...q, cursor: first.nextCursor! });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("validation_error");
    }
  });
});

describe("RT-1837 cashier exceptions — audit", () => {
  it("emits one cashier_exceptions.summary_read with no figure and no operator id, after a 200 only", async () => {
    if (skip()) return;
    http.audit.payloads.length = 0;
    await summary(SES_OWNER_ALL, { store_id: STORE_A_X, ...MARCH });
    await get(SES_OWNER_ALL, { from: "2027-03-01" });
    await get(SES_STAFF, MARCH);
    await get(SES_OWNER_ALL, { store_id: STORE_B_X, ...MARCH });
    await new Promise((r) => setTimeout(r, 50));
    const events = http.audit.payloads.filter((p) => JSON.stringify(p).includes("cashier_exceptions.summary_read"));
    expect(events).toHaveLength(1);
    const text = JSON.stringify(events[0]);
    expect(text).toContain(STORE_A_X);
    expect(text).toContain('"operator_count":4');
    for (const secret of [OP_A, OP_B, "0.0500", "12.5000"]) expect(text).not.toContain(secret);
  });
});

describe("RT-1837 consoleListSales — operator_user_id drill-down", () => {
  const list = (session: string, query: Query): request.Test => http.get("/api/v1/sales", session, query);

  it("returns only that operator's sales (voided ones included, as the list shows them)", async () => {
    if (skip()) return;
    const res = await list(SES_OWNER_ALL, { store_id: STORE_A_X, ...MARCH, operator_user_id: OP_B, page_size: 100 });
    expect(res.status).toBe(200);
    const items = res.body.items as Array<{ operator: { userRef: string }; voided: boolean }>;
    expect(items).toHaveLength(33);
    expect(items.every((i) => i.operator.userRef === OP_B)).toBe(true);
    expect(items.filter((i) => i.voided)).toHaveLength(3);
    const upper = await list(SES_OWNER_ALL, { store_id: STORE_A_X, ...MARCH, operator_user_id: OP_B.toUpperCase(), page_size: 100 });
    expect(upper.body.items).toHaveLength(33);
  });

  it("an operator with no sale in the store gives an empty page; another tenant's operator too", async () => {
    if (skip()) return;
    for (const operator of [OP_D, OP_BT]) {
      const res = await list(SES_OWNER_ALL, { store_id: STORE_A_X, ...MARCH, operator_user_id: operator });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ items: [], nextCursor: null });
    }
  });

  it("keeps the store scope: a narrowed manager or another tenant's store is still 404", async () => {
    if (skip()) return;
    expectNotFound(await list(SES_MANAGER_ACTIVE, { store_id: STORE_A_X, ...MARCH, operator_user_id: OP_A }));
    expectNotFound(await list(SES_OWNER_ALL, { store_id: STORE_B_X, ...MARCH, operator_user_id: OP_BT }));
  });

  it("binds the cursor to the operator and pages exactly", async () => {
    if (skip()) return;
    const first = await list(SES_OWNER_ALL, { store_id: STORE_A_X, ...MARCH, operator_user_id: OP_A, page_size: 40 });
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(40);
    const second = await list(SES_OWNER_ALL, { store_id: STORE_A_X, ...MARCH, operator_user_id: OP_A, page_size: 40, cursor: first.body.nextCursor });
    expect(second.body.items).toHaveLength(3);
    expect(second.body.nextCursor).toBeNull();
    const reused = await list(SES_OWNER_ALL, { store_id: STORE_A_X, ...MARCH, operator_user_id: OP_B, page_size: 40, cursor: first.body.nextCursor });
    expect(reused.status).toBe(400);
  });

  it("refuses a malformed operator_user_id", async () => {
    if (skip()) return;
    const res = await list(SES_OWNER_ALL, { store_id: STORE_A_X, ...MARCH, operator_user_id: "not-a-uuid" });
    expect(res.status).toBe(400);
  });
});
