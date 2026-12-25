/**
 * RTV-144 — the cash differences over HTTP against real Postgres (Testcontainers, every migration, the
 * NOBYPASSRLS `app_test` pool) and the real module graph. Only cookie authentication is faked.
 *
 * What this proves: short and over never net; the per-shift limit and the repeated-shortage rule at
 * their edges; the store's local day; currencies apart; counted and not-counted force closes, open
 * shifts and silent tills; role, store scope and tenant; the contract shape and the audit event.
 *
 * Docker policy (`console-http-harness.ts`): HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { randomBytes, randomUUID } from "node:crypto";

import type { ValidateFunction } from "ajv";

import { STORE_A_X, STORE_A_Y, STORE_B_X, TENANT_A } from "../catalog/__support__/isolation-harness";
import { S_DELETED, SES_OWNER_ALL } from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import {
  CASHIER,
  DASHBOARD_TOKEN,
  SES_MANAGER,
  SES_STAFF,
  seedConsoleSalesFixture,
} from "./__support__/console-sales-fixture";
import { expectValid, useConsoleHttpHarness, type Query } from "./__support__/console-http-harness";
import type { PgTestEnv } from "../_helpers/postgres-container";

const PATH = "/api/v1/cash-differences";
const MAIN = "0a000000-0000-7000-8000-000000144001";
const THREE = "0a000000-0000-7000-8000-000000144002";
const TWO = "0a000000-0000-7000-8000-000000144003";
const UNDER = "0a000000-0000-7000-8000-000000144004";
const EMPTY = "0a000000-0000-7000-8000-000000144005";
/** A past range with fixed instants. Cairo is UTC+3 then. */
const PERIOD = { from: "2026-09-10", to: "2026-09-12" };

/** A terminal of `storeId`, last heard from at the SQL instant `seen` (never, by default). */
async function seedDevice(env: PgTestEnv, storeId: string, seen = "NULL", revoked = "NULL"): Promise<string> {
  const id = randomUUID();
  await env.admin.query(
    `INSERT INTO devices (id, tenant_id, store_id, token_hash, label, last_seen_at, revoked_at)
     VALUES ($1, $2, $3, $4, 'till-144', ${seen}, ${revoked})`,
    [id, TENANT_A, storeId, randomBytes(32).toString("hex")],
  );
  return id;
}

/** An open cash-up shift on a terminal of its own, opened on `businessDate`. */
async function seedShift(env: PgTestEnv, storeId: string, businessDate: string, currency = "EGP") {
  const shiftId = randomUUID();
  const deviceId = await seedDevice(env, storeId);
  await env.admin.query(
    `INSERT INTO shifts
       (shift_id, tenant_id, store_id, opening_device_id, opening_cashier_user_id, opened_at, source,
        currency_code, opening_float, business_date, received_at, recorded_by_user_id, payload_hash)
     VALUES ($1, $2, $3, $4, $5, $6::date, 'cash_up', $7, 0, $6::date, now(), $5, $8)`,
    [shiftId, TENANT_A, storeId, deviceId, CASHIER, businessDate, currency, randomBytes(32)],
  );
  return { shiftId, deviceId };
}

interface CloseSeed {
  readonly storeId: string;
  /** A SQL timestamptz expression. */
  readonly at: string;
  readonly variance: string;
  readonly currency?: string;
  readonly kind?: "normal" | "forced";
}

async function seedClose(env: PgTestEnv, c: CloseSeed): Promise<void> {
  const currency = c.currency ?? "EGP";
  const kind = c.kind ?? "normal";
  const { shiftId, deviceId } = await seedShift(env, c.storeId, "2026-09-01", currency);
  await env.admin.query(
    `INSERT INTO shift_closes
       (shift_id, tenant_id, store_id, device_id, currency_code, closed_at, closing_user_id, close_kind,
        forced_reason, opening_float, cash_sales_total, cash_refunds_total, pay_in_total, pay_out_total,
        expected_cash, counted_cash, variance, sale_count, recorded_by_user_id, received_at, payload_hash)
     VALUES ($1, $2, $3, $4, $5, ${c.at}, $6, $7, $8, 0, 2000, 0, 0, 0,
             2000, 2000 + $9::numeric, $9::numeric, 1, $6, now(), $10)`,
    [
      shiftId,
      TENANT_A,
      c.storeId,
      deviceId,
      currency,
      CASHIER,
      kind,
      kind === "forced" ? "stuck" : null,
      c.variance,
      randomBytes(32),
    ],
  );
  await env.admin.query(`UPDATE shifts SET lifecycle_state = $2 WHERE shift_id = $1`, [
    shiftId,
    kind === "forced" ? "closed_forced" : "closed",
  ]);
}

/** A manager's not-counted force close (no `shift_closes` row). */
/** A shift from a till without cash-up: it was never going to be counted. */
async function seedLegacyShift(env: PgTestEnv, storeId: string) {
  const shiftId = randomUUID();
  const deviceId = await seedDevice(env, storeId);
  await env.admin.query(
    `INSERT INTO shifts (shift_id, tenant_id, store_id, opening_device_id, opening_cashier_user_id, opened_at)
     VALUES ($1, $2, $3, $4, $5, '2026-09-01')`,
    [shiftId, TENANT_A, storeId, deviceId, CASHIER],
  );
  return { shiftId, deviceId };
}

async function seedUncounted(env: PgTestEnv, storeId: string, at: string, legacy = false): Promise<void> {
  const { shiftId, deviceId } = legacy
    ? await seedLegacyShift(env, storeId)
    : await seedShift(env, storeId, "2026-09-01");
  await env.admin.query(
    `INSERT INTO shift_forced_closes
       (shift_id, tenant_id, store_id, opening_device_id, closed_via, closed_by_user_id, closed_at,
        forced_reason, payload_hash)
     VALUES ($1, $2, $3, $4, 'console', $5, $6, 'stuck', $7)`,
    [shiftId, TENANT_A, storeId, deviceId, CASHIER, at, randomBytes(32)],
  );
  await env.admin.query(`UPDATE shifts SET lifecycle_state = 'closed_forced' WHERE shift_id = $1`, [shiftId]);
}

/** Short closes `daysAgo` days before now, in a UTC store. */
async function seedShorts(env: PgTestEnv, storeId: string, shorts: ReadonlyArray<readonly [number, string]>) {
  for (const [daysAgo, amount] of shorts) {
    await seedClose(env, { storeId, at: `now() - interval '${daysAgo} days'`, variance: `-${amount}` });
  }
}

async function seed(env: PgTestEnv): Promise<void> {
  await seedConsoleSalesFixture(env);
  await env.admin.query(
    `INSERT INTO stores (id, tenant_id, code, name, timezone)
     VALUES ($1, $6, 'rtv144-1', 'ZZ Main', 'Africa/Cairo'), ($2, $6, 'rtv144-2', 'ZZ Three', 'UTC'),
            ($3, $6, 'rtv144-3', 'ZZ Two', 'UTC'), ($4, $6, 'rtv144-4', 'ZZ Under', 'UTC'),
            ($5, $6, 'rtv144-5', 'ZZ Empty', 'UTC')`,
    [MAIN, THREE, TWO, UNDER, EMPTY, TENANT_A],
  );

  const noon = "'2026-09-11T09:00:00Z'";
  for (const variance of ["-50.0000", "50.0000", "-49.9999", "0"]) {
    await seedClose(env, { storeId: MAIN, at: noon, variance });
  }
  await seedClose(env, { storeId: MAIN, at: noon, variance: "-10", kind: "forced" });
  await seedClose(env, { storeId: MAIN, at: noon, variance: "-100", currency: "USD" });
  // 00:30 on 10 September in Cairo (inside), and 00:30 on 13 September (outside).
  await seedClose(env, { storeId: MAIN, at: "'2026-09-09T21:30:00Z'", variance: "-5" });
  await seedClose(env, { storeId: MAIN, at: "'2026-09-12T21:30:00Z'", variance: "-1000" });
  await seedUncounted(env, MAIN, "2026-09-11T09:00:00Z");
  await seedUncounted(env, MAIN, "2026-09-20T09:00:00Z");
  await seedUncounted(env, MAIN, "2026-09-11T09:00:00Z", true);
  await seedShift(env, MAIN, "2026-09-12");
  await seedShift(env, MAIN, "2026-09-13");

  await seedDevice(env, MAIN, "'2026-09-05T09:00:00Z'");
  await seedDevice(env, MAIN, "'2026-09-05T09:00:00Z'", "now()");
  await seedDevice(env, MAIN, "'2026-08-01T09:00:00Z'");
  await seedDevice(env, MAIN, "now()");
  await seedDevice(env, MAIN, "now() - interval '2 hours'");

  // The window is today and the 6 days before it: the 7-day-old close is outside.
  await seedShorts(env, THREE, [[0, "100"], [3, "60"], [6, "40"], [7, "500"]]);
  await seedShorts(env, TWO, [[0, "250"], [1, "250"]]);
  // A short in another currency is not a third one.
  await seedClose(env, { storeId: TWO, at: "now()", variance: "-300", currency: "USD" });
  await seedShorts(env, UNDER, [[0, "100"], [1, "60"], [2, "39.9999"]]);
}

const http = useConsoleHttpHarness({ label: "RTV-144 cash differences", contractId: "console-cash-differences.openapi", seed });
let resultSchema: ValidateFunction;

beforeAll(() => {
  resultSchema = http.schema("ConsoleCashDifferences");
});

interface Store {
  storeRef: string;
  storeName: string;
  currencies: Array<Record<string, unknown>>;
  repeatedShortage: { shortCloses: number; shortTotal: string; windowFrom: string; windowTo: string } | null;
  uncountedForcedCloses: number;
  openShifts: number;
  silentTills: number;
}

async function read(session: string, query: Query = PERIOD): Promise<Store[]> {
  const res = await http.get(PATH, session, query);
  if (res.status !== 200) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
  expect(res.headers["cache-control"]).toBe("no-store");
  expectValid(resultSchema, res.body);
  return res.body.stores as Store[];
}

const one = async (storeId: string, query: Query = PERIOD): Promise<Store> =>
  (await read(SES_OWNER_ALL, { ...query, store_id: storeId }))[0]!;

describe("RTV-144 cash differences", () => {
  it("keeps short and over apart, per currency, on the store's local days", async () => {
    if (http.skip()) return;
    const store = await one(MAIN);
    expect(store.currencies).toEqual([
      {
        currencyCode: "EGP",
        shortTotal: "114.9999",
        overTotal: "50.0000",
        shortCloses: 4,
        overCloses: 1,
        countedCloses: 6,
        countedForcedCloses: 1,
        closesWithDifference: 5,
        // -50 and +50; -49.9999 is under the limit.
        closesAtOrOverLimit: 2,
      },
      {
        currencyCode: "USD",
        shortTotal: "100.0000",
        overTotal: "0.0000",
        shortCloses: 1,
        overCloses: 0,
        countedCloses: 1,
        countedForcedCloses: 0,
        closesWithDifference: 1,
        closesAtOrOverLimit: null,
      },
    ]);
  });

  it("counts not-counted force closes, shifts still open by `to` and silent tills", async () => {
    if (http.skip()) return;
    expect(await one(MAIN)).toMatchObject({ uncountedForcedCloses: 1, openShifts: 1, silentTills: 1 });
    // A long period also counts the till last heard early in it.
    expect(await one(MAIN, { from: "2026-07-20", to: "2026-09-12" })).toMatchObject({ silentTills: 2 });
    // `to` today: only the till quiet for two hours is silent, not the live one.
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
    expect(await one(MAIN, { from: today, to: today })).toMatchObject({ openShifts: 2, silentTills: 1 });
  });

  it("flags a repeated shortage at 3 closes and 200, whatever the range", async () => {
    if (http.skip()) return;
    const three = await one(THREE);
    expect(three.currencies).toEqual([]);
    expect(three.repeatedShortage).toMatchObject({ shortCloses: 3, shortTotal: "200.0000" });
    const { windowFrom, windowTo } = three.repeatedShortage!;
    expect((Date.parse(windowTo) - Date.parse(windowFrom)) / 86_400_000).toBe(6);
    expect((await one(TWO)).repeatedShortage).toBeNull();
    expect((await one(UNDER)).repeatedShortage).toBeNull();
  });

  it("lists every live store by name, also one with no close", async () => {
    if (http.skip()) return;
    const stores = await read(SES_OWNER_ALL);
    expect(stores.map((s) => s.storeName).filter((n) => n.startsWith("ZZ"))).toEqual([
      "ZZ Empty",
      "ZZ Main",
      "ZZ Three",
      "ZZ Two",
      "ZZ Under",
    ]);
    expect(stores.map((s) => s.storeRef)).not.toContain(S_DELETED);
    expect(stores.find((s) => s.storeRef === EMPTY)).toEqual({
      storeRef: EMPTY,
      storeName: "ZZ Empty",
      currencies: [],
      repeatedShortage: null,
      uncountedForcedCloses: 0,
      openShifts: 0,
      silentTills: 0,
    });
    expect(JSON.stringify(stores)).not.toContain(CASHIER);
  });

  it("applies the store scope, the tenant and the roles", async () => {
    if (http.skip()) return;
    expect((await read(SES_MANAGER)).map((s) => s.storeRef).sort()).toEqual([STORE_A_X, STORE_A_Y].sort());
    for (const [session, storeId] of [
      [SES_MANAGER, MAIN],
      [SES_OWNER_ALL, STORE_B_X],
      [SES_OWNER_ALL, S_DELETED],
    ] as const) {
      expect((await http.get(PATH, session, { ...PERIOD, store_id: storeId })).status).toBe(404);
    }
    expect((await http.get(PATH, SES_STAFF, PERIOD)).status).toBe(404);
    const bearer = await http.get(PATH, null, PERIOD).set("Authorization", `Bearer ${DASHBOARD_TOKEN}`);
    expect(bearer.status).toBe(401);
  });

  it("refuses an unknown key, a missing or reversed range and more than 92 days", async () => {
    if (http.skip()) return;
    const status = async (query: Query) => (await http.get(PATH, SES_OWNER_ALL, query)).status;
    expect(await status({ ...PERIOD, tenant_id: TENANT_A })).toBe(400);
    expect(await status({ from: PERIOD.from })).toBe(400);
    expect(await status({ from: "2026-09-12", to: "2026-09-10" })).toBe(400);
    expect(await status({ from: "2026-06-01", to: "2026-09-01" })).toBe(400);
    expect(await status({ from: "2026-06-02", to: "2026-09-01" })).toBe(200);
  });

  it("audits the read without a figure", async () => {
    if (http.skip()) return;
    const before = http.audit.payloads.length;
    await one(MAIN);
    const written = JSON.stringify(http.audit.payloads.slice(before));
    expect(written).toContain("cash_differences.read");
    expect(written).not.toContain("114.9999");
  });
});
