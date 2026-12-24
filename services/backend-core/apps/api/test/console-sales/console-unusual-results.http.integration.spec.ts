/**
 * RTV-82 — the unusual results over HTTP against real Postgres (Testcontainers, every migration, the
 * NOBYPASSRLS `app_test` pool) and the real module graph. Only cookie authentication is faked.
 *
 * What this proves: the figures of a finding in the store's own timezone; voided sales left out;
 * voids counted; the till that has not been heard from; a young store not judged; role, store scope
 * and tenant; the contract shape and the audit event.
 *
 * Docker policy (`console-http-harness.ts`): HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import type { ValidateFunction } from "ajv";

import { STORE_B_X, TENANT_A } from "../catalog/__support__/isolation-harness";
import { SES_OWNER_ALL } from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import {
  CASHIER,
  DASHBOARD_TOKEN,
  SES_MANAGER,
  SES_MANAGER_ACTIVE,
  SES_STAFF,
  seedConsoleSalesFixture,
} from "./__support__/console-sales-fixture";
import { expectValid, useConsoleHttpHarness, type Query } from "./__support__/console-http-harness";
import type { PgTestEnv } from "../_helpers/postgres-container";

const PATH = "/api/v1/unusual-results";
const ZERO_HASH = "0".repeat(64);
/** This suite's own stores, so the fixture's fixed-date sales cannot land on a compared weekday. */
const OLD_STORE = "0a000000-0000-7000-8000-000000082001";
const YOUNG_STORE = "0a000000-0000-7000-8000-000000082002";
const TILL = "0a000000-0000-7000-8000-000000082003";

interface SeedInput {
  readonly storeId: string;
  /** 0 is the judged day (yesterday); 1 is the same weekday a week before. */
  readonly weeksAgo: number;
  readonly total: string;
  readonly voided?: boolean;
}

let sequence = 0;

/** One received sale on the store's own business date; `voided` adds its void on the judged day. */
async function seedSale(env: PgTestEnv, s: SeedInput): Promise<void> {
  sequence += 1;
  const r = await env.admin.query<{ id: string; day: string }>(
    `INSERT INTO sales
       (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date,
        source_system, external_id, payload_hash, created_by, sync_status, tender_count)
     SELECT gen_random_uuid(), $1, st.id, 'EGP', $3::numeric, now(),
            (now() AT TIME ZONE st.timezone)::date - 1 - $4::int * 7,
            'rtv82', $5, $6, $7, 'synced', 0
       FROM stores st WHERE st.id = $2
     RETURNING id::text, business_date::text AS day`,
    [TENANT_A, s.storeId, s.total, s.weeksAgo, `rtv82-${sequence}`, ZERO_HASH, CASHIER],
  );
  if (s.voided) {
    await env.admin.query(
      `INSERT INTO sale_voids
         (id, sale_id, tenant_id, store_id, business_date, source_system, external_id, payload_hash, created_by)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 'rtv82', $5, $6, $7)`,
      [r.rows[0]!.id, TENANT_A, s.storeId, r.rows[0]!.day, `rtv82-void-${sequence}`, ZERO_HASH, CASHIER],
    );
  }
}

async function seed(env: PgTestEnv): Promise<void> {
  await seedConsoleSalesFixture(env);
  await env.admin.query(
    `INSERT INTO stores (id, tenant_id, code, name, timezone)
     VALUES ($1, $3, 'rtv82-old', 'Delta', 'Africa/Cairo'), ($2, $3, 'rtv82-new', 'Harbour', 'UTC')`,
    [OLD_STORE, YOUNG_STORE, TENANT_A],
  );
  await env.admin.query(`INSERT INTO devices (id, tenant_id, store_id, token_hash, label) VALUES ($1, $2, $3, $4, 'till-82')`, [
    TILL,
    TENANT_A,
    OLD_STORE,
    "8".repeat(64),
  ]);
  for (let weeksAgo = 1; weeksAgo <= 6; weeksAgo += 1) await seedSale(env, { storeId: OLD_STORE, weeksAgo, total: "100" });
  await seedSale(env, { storeId: OLD_STORE, weeksAgo: 0, total: "20" });
  for (let i = 0; i < 3; i += 1) await seedSale(env, { storeId: OLD_STORE, weeksAgo: 0, total: "500", voided: true });
  // Two weeks of history: not judged.
  await seedSale(env, { storeId: YOUNG_STORE, weeksAgo: 2, total: "100" });
}

const http = useConsoleHttpHarness({ label: "RTV-82 unusual results", contractId: "console-unusual-results.openapi", seed });
let resultSchema: ValidateFunction;

beforeAll(() => {
  resultSchema = http.schema("ConsoleUnusualResults");
});

interface Body {
  storesInScope: number;
  storesNotJudged: number;
  stores: Array<{
    storeRef: string;
    weeksCompared: number;
    mayBeIncomplete: boolean;
    findings: Array<{ kind: string; value: string; usual: string; weeks: unknown[] }>;
  }>;
}

async function read(session: string, query: Query = {}): Promise<Body> {
  const res = await http.get(PATH, session, query);
  if (res.status !== 200) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
  expect(res.headers["cache-control"]).toBe("no-store");
  expectValid(resultSchema, res.body);
  return res.body as Body;
}

const found = (body: Body) => body.stores.find((s) => s.storeRef === OLD_STORE);

describe("RTV-82 unusual results", () => {
  it("lists the store with its figures, leaving voided sales out of the total", async () => {
    if (http.skip()) return;
    const store = found(await read(SES_OWNER_ALL));
    expect(store!.weeksCompared).toBe(6);
    expect(store!.findings.map((f) => [f.kind, f.value, f.usual])).toEqual([
      ["sales_below", "20.0000", "100.0000"],
      ["reversals_above", "3", "0"],
    ]);
    expect(store!.findings[0]!.weeks).toHaveLength(6);
  });

  it("counts a store with too little history as not judged", async () => {
    if (http.skip()) return;
    const body = await read(SES_OWNER_ALL, { store_id: YOUNG_STORE });
    expect(body).toMatchObject({ storesInScope: 1, storesNotJudged: 1, stores: [] });
  });

  it("names a till that has not been heard from since the day ended", async () => {
    if (http.skip()) return;
    const seen = (age: string) =>
      http.env().admin.query(`UPDATE devices SET last_seen_at = now() - $2::interval WHERE id = $1`, [TILL, age]);
    await seen("4 days");
    expect(found(await read(SES_OWNER_ALL))!.mayBeIncomplete).toBe(true);
    await seen("0 seconds");
    expect(found(await read(SES_OWNER_ALL))!.mayBeIncomplete).toBe(false);
  });

  it("applies the store scope: a manager not granted the store never sees it", async () => {
    if (http.skip()) return;
    expect(found(await read(SES_MANAGER))).toBeUndefined();
    expect((await read(SES_MANAGER_ACTIVE)).storesInScope).toBe(1);
    expect((await http.get(PATH, SES_MANAGER, { store_id: OLD_STORE })).status).toBe(404);
  });

  it("refuses another tenant's store, a role outside the list, a bearer and an unknown key", async () => {
    if (http.skip()) return;
    expect((await http.get(PATH, SES_OWNER_ALL, { store_id: STORE_B_X })).status).toBe(404);
    expect((await http.get(PATH, SES_STAFF)).status).toBe(404);
    expect((await http.get(PATH, null).set("Authorization", `Bearer ${DASHBOARD_TOKEN}`)).status).toBe(401);
    expect((await http.get(PATH, SES_OWNER_ALL, { tenant_id: TENANT_A })).status).toBe(400);
  });

  it("audits the read without a figure", async () => {
    if (http.skip()) return;
    const before = http.audit.payloads.length;
    await read(SES_OWNER_ALL, { store_id: OLD_STORE });
    const written = JSON.stringify(http.audit.payloads.slice(before));
    expect(written).toContain("unusual_results.read");
    expect(written).not.toContain("20.0000");
  });
});
