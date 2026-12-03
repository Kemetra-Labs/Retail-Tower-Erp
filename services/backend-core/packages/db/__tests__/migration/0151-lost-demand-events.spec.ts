/**
 * RT-1695: `0151_lost_demand_events` migration test (decision record RT-1646 §3, §7 item 2).
 *
 * Validates `packages/db/drizzle/0151_lost_demand_events.sql` (+ `.down.sql`) on a real PostgreSQL
 * (Testcontainers), applied on top of every earlier migration with tenants, stores, users and devices already present
 * (the UPGRADE path):
 *   - no backfill: the table is empty after the migration;
 *   - FORCE RLS and the exact policy set (SELECT, INSERT; no UPDATE, no DELETE);
 *   - the CHECKs (reason, item_kind with exactly one subject, barcode and description lengths, quantity), the durable
 *     UNIQUE (tenant, store, client_event_id) and the same-tenant store foreign key;
 *   - RLS as the NOBYPASSRLS app role: own tenant and the store sentinel for reads; inserts only into the pinned store
 *     ('*' and '' refuse); an empty GUC sees nothing (no 22P02); no update and no delete;
 *   - as a NOSUPERUSER owner under FORCE RLS with the GUC pre-set to '';
 *   - the down refuses while any event exists, also as a NOSUPERUSER owner under FORCE RLS, drops only this table
 *     otherwise, and the up re-applies cleanly.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { PoolClient } from "pg";

import { applyMigrationsBefore, asApp, asMigrationOwner, errorCode } from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0151_lost_demand_events.sql";
const UP_PATH = resolve(DRIZZLE_DIR, UP_NAME);
const DOWN_PATH = resolve(DRIZZLE_DIR, "0151_lost_demand_events.down.sql");

const id = (n: string): string => `16950000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const STORE_A = id("0a101");
const STORE_A2 = id("0a102");
const STORE_B = id("0b101");
const OPERATOR = id("0c001");
const DEVICE_A = id("0d0a1");
const DEVICE_B = id("0d0b1");

const T = "lost_demand_events";
const INSERT = `INSERT INTO ${T}
  (id, tenant_id, store_id, client_event_id, terminal_id, operator_id, reason, item_kind, product_id, barcode,
   description, quantity_requested, business_day, captured_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, '2026-12-03', '2026-12-03T10:00:00Z')`;

interface Ev {
  tenant: string;
  store: string;
  device: string;
  clientEventId?: string;
  reason?: string;
  itemKind?: string;
  productId?: string | null;
  barcode?: string | null;
  description?: string | null;
  quantity?: number;
}

let seq = 0;
function params(e: Ev): unknown[] {
  seq += 1;
  const n = String(seq).padStart(4, "0");
  const kind = e.itemKind ?? "barcode";
  return [
    `16950000-0000-7000-8000-00000001${n}`,
    e.tenant,
    e.store,
    e.clientEventId ?? `16950000-0000-7000-8000-00000002${n}`,
    e.device,
    OPERATOR,
    e.reason ?? "not_carried",
    kind,
    e.productId ?? null,
    e.barcode === undefined ? (kind === "barcode" ? "6221234567890" : null) : e.barcode,
    e.description ?? null,
    e.quantity ?? 1,
  ];
}

const A: Ev = { tenant: TENANT_A, store: STORE_A, device: DEVICE_A };
const B: Ev = { tenant: TENANT_B, store: STORE_B, device: DEVICE_B };

let env: PgTestEnv | null = null;
let dockerSkipReason: string | null = null;
let upSql = "";
let downSql = "";

const skip = (): boolean => dockerSkipReason !== null && process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1";

function guard(): PgTestEnv {
  if (!env) throw new Error(`Docker unavailable: ${dockerSkipReason}`);
  return env;
}

async function seedBefore(pgEnv: PgTestEnv): Promise<void> {
  await pgEnv.admin.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES
       ($1, 'lost-a', 'Lost A', 'USD'), ($2, 'lost-b', 'Lost B', 'USD')`,
    [TENANT_A, TENANT_B],
  );
  await pgEnv.admin.query(
    `INSERT INTO stores (id, tenant_id, code, name) VALUES
       ($1, $4, 'a1', 'A1'), ($2, $4, 'a2', 'A2'), ($3, $5, 'b1', 'B1')`,
    [STORE_A, STORE_A2, STORE_B, TENANT_A, TENANT_B],
  );
  await pgEnv.admin.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'lost-op@fixture.invalid', NULL)`, [
    OPERATOR,
  ]);
  await pgEnv.admin.query(
    `INSERT INTO devices (id, tenant_id, store_id, token_hash) VALUES
       ($1, $3, $4, decode(md5('rt1695-a'), 'hex')), ($2, $5, $6, decode(md5('rt1695-b'), 'hex'))`,
    [DEVICE_A, DEVICE_B, TENANT_A, STORE_A, TENANT_B, STORE_B],
  );
}

/** An event written as the superuser (fixtures). */
function insertRow(pgEnv: PgTestEnv, e: Ev): Promise<unknown> {
  return pgEnv.admin.query(INSERT, params(e));
}

/** Run `work` as the app role with the tenant GUC and the store sentinel; rolls back. */
function asTenant<T2>(tenant: string | null, store: string | null, work: (c: PoolClient) => Promise<T2>): Promise<T2> {
  return asApp(guard(), tenant, async (c) => {
    if (store !== null) await c.query("SELECT set_config('app.current_store', $1, true)", [store]);
    return work(c);
  });
}

async function expectCode(work: Promise<unknown>, code: string): Promise<void> {
  await expect(work).rejects.toMatchObject({ code });
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
    await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
    await seedBefore(env);
  } catch (err: unknown) {
    dockerSkipReason = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      // eslint-disable-next-line no-console
      console.warn(`\n[0151-lost-demand-events.spec] Docker NOT AVAILABLE, skipping. Reason: ${dockerSkipReason}\n`);
      return;
    }
    throw new Error(`Container start failed: ${dockerSkipReason}`);
  }
  upSql = readFileSync(UP_PATH, "utf8");
  downSql = readFileSync(DOWN_PATH, "utf8");
  await env.admin.query(upSql);
  // Re-grant AFTER 0151: ensureAppRole's GRANT ON ALL TABLES only covers tables that exist at grant time.
  await ensureAppRole(env);
}, 180_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  if (skip() || !env) return;
  if ((await env.admin.query(`SELECT to_regclass($1) AS t`, [T])).rows[0].t !== null) {
    await env.admin.query(`DELETE FROM ${T}`);
  }
});

describe("0151: files exist", () => {
  it("up + down migration files are present", () => {
    expect(existsSync(UP_PATH)).toBe(true);
    expect(existsSync(DOWN_PATH)).toBe(true);
  });
});

describe("0151: no backfill", () => {
  it("the table is empty after the migration", async () => {
    if (skip()) return;
    const r = await guard().admin.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${T}`);
    expect(r.rows[0]!.n).toBe("0");
  });
});

describe("0151: table, indexes and policies", () => {
  it("has RLS enabled + forced, exactly SELECT and INSERT policies, and the summary indexes", async () => {
    if (skip()) return;
    const a = guard().admin;
    const t = await a.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, [T]);
    expect(t.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const pol = await a.query<{ cmd: string }>(`SELECT cmd FROM pg_policies WHERE tablename = $1`, [T]);
    expect(pol.rows.map((r) => r.cmd).sort()).toEqual(["INSERT", "SELECT"]);
    const idx = await a.query<{ indexname: string }>(`SELECT indexname FROM pg_indexes WHERE tablename = $1`, [T]);
    expect(idx.rows.map((r) => r.indexname)).toEqual(
      expect.arrayContaining(["idx_lost_demand_events_store_day", "idx_lost_demand_events_tenant_day"]),
    );
  });
});

describe("0151: constraints", () => {
  it("accepts only out_of_stock / not_carried (23514)", async () => {
    if (skip()) return;
    await expectCode(insertRow(guard(), { ...A, reason: "discontinued" }), "23514");
    await insertRow(guard(), { ...A, reason: "out_of_stock" });
  });

  it("holds exactly the one subject item_kind names (23514)", async () => {
    if (skip()) return;
    await expectCode(insertRow(guard(), { ...A, itemKind: "product" }), "23514");
    await expectCode(insertRow(guard(), { ...A, itemKind: "barcode", description: "blue umbrella" }), "23514");
    await expectCode(insertRow(guard(), { ...A, itemKind: "text" }), "23514");
    await expectCode(insertRow(guard(), { ...A, itemKind: "customer" }), "23514");
    await insertRow(guard(), { ...A, itemKind: "text", description: "blue umbrella" });
  });

  it("bounds the barcode (1..200), the description (2..60) and the quantity (1..99) (23514)", async () => {
    if (skip()) return;
    await expectCode(insertRow(guard(), { ...A, barcode: "" }), "23514");
    await expectCode(insertRow(guard(), { ...A, barcode: "9".repeat(201) }), "23514");
    await expectCode(insertRow(guard(), { ...A, itemKind: "text", description: "x" }), "23514");
    await expectCode(insertRow(guard(), { ...A, itemKind: "text", description: "x".repeat(61) }), "23514");
    await expectCode(insertRow(guard(), { ...A, quantity: 0 }), "23514");
    await expectCode(insertRow(guard(), { ...A, quantity: 100 }), "23514");
    await insertRow(guard(), { ...A, barcode: "9".repeat(200), quantity: 99 });
  });

  it("one event per tenant, store and client_event_id (23505); the same id in another store is a new event", async () => {
    if (skip()) return;
    const clientEventId = id("0e001");
    await insertRow(guard(), { ...A, clientEventId });
    await expectCode(insertRow(guard(), { ...A, clientEventId }), "23505");
    await insertRow(guard(), { ...A, store: STORE_A2, clientEventId });
  });

  it("the store must belong to the row's own tenant, and the terminal must exist (23503)", async () => {
    if (skip()) return;
    await expectCode(insertRow(guard(), { ...A, store: STORE_B }), "23503");
    await expectCode(insertRow(guard(), { ...A, device: id("0d999") }), "23503");
  });
});

describe("0151: tenant and store isolation under FORCE RLS as the app role", () => {
  it("reads follow the tenant and the store sentinel; an unset or empty GUC reads nothing (no 22P02)", async () => {
    if (skip()) return;
    await insertRow(guard(), A);
    await insertRow(guard(), { ...A, store: STORE_A2 });
    await insertRow(guard(), B);
    const count = (tenant: string | null, store: string | null): Promise<number> =>
      asTenant(tenant, store, async (c) => (await c.query(`SELECT 1 FROM ${T}`)).rowCount ?? 0);
    expect(await count(TENANT_A, "*")).toBe(2);
    expect(await count(TENANT_A, STORE_A)).toBe(1);
    expect(await count(TENANT_A, "")).toBe(0);
    expect(await count(TENANT_A, STORE_B)).toBe(0);
    expect(await count(null, "*")).toBe(0);
    expect(await count("", "*")).toBe(0);
  });

  it("an insert lands only in the pinned store of the own tenant (42501 otherwise)", async () => {
    if (skip()) return;
    const own = await asTenant(TENANT_A, STORE_A, (c) => c.query(INSERT, params(A)));
    expect(own.rowCount).toBe(1);
    await expectCode(asTenant(TENANT_A, STORE_A, (c) => c.query(INSERT, params({ ...A, store: STORE_A2 }))), "42501");
    await expectCode(asTenant(TENANT_A, "*", (c) => c.query(INSERT, params(A))), "42501");
    await expectCode(asTenant(TENANT_A, "", (c) => c.query(INSERT, params(A))), "42501");
    await expectCode(asTenant(TENANT_A, STORE_B, (c) => c.query(INSERT, params(B))), "42501");
    await expectCode(asTenant("", STORE_A, (c) => c.query(INSERT, params(A))), "42501");
  });

  it("no event can be changed or deleted by the app role (no UPDATE, no DELETE policy)", async () => {
    if (skip()) return;
    await insertRow(guard(), A);
    const upd = await asTenant(TENANT_A, "*", (c) => c.query(`UPDATE ${T} SET quantity_requested = 2 WHERE tenant_id = $1`, [TENANT_A]));
    expect(upd.rowCount).toBe(0);
    const del = await asTenant(TENANT_A, "*", (c) => c.query(`DELETE FROM ${T} WHERE tenant_id = $1`, [TENANT_A]));
    expect(del.rowCount).toBe(0);
    const kept = await guard().admin.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${T}`);
    expect(kept.rows[0]!.n).toBe("1");
  });
});

describe("0151: down and up again", () => {
  it("reads as a NOSUPERUSER owner under FORCE RLS with the GUC pre-set to ''", async () => {
    if (skip()) return;
    const e = guard();
    await asMigrationOwner(e, { role: "mig_owner_0151", tables: [T], functions: [] }, async () => {
      const client = await e.admin.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL ROLE mig_owner_0151");
        await client.query("SELECT set_config('app.current_tenant', '', true)");
        const r = await client.query(`SELECT count(*)::int AS n FROM ${T}`);
        expect(r.rows[0]).toEqual({ n: 0 });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });
  });

  it("the down refuses while any event exists, so a rollback never loses recorded demand (23514)", async () => {
    if (skip()) return;
    await insertRow(guard(), A);
    await expectCode(guard().admin.query(downSql), "23514");
    const still = await guard().admin.query(`SELECT to_regclass($1) AS t`, [T]);
    expect(still.rows[0]).toEqual({ t: T });
  });

  it("the down refuses as a NOSUPERUSER owner under FORCE RLS too (a bare count would see no rows)", async () => {
    if (skip()) return;
    await insertRow(guard(), B);
    const e = guard();
    const owner = { role: "rt1695_migration_owner", tables: [T, "tenants"], functions: [] };
    const code = await asMigrationOwner(e, owner, async () => {
      const client = await e.admin.connect();
      try {
        await client.query(`SET ROLE ${owner.role}`);
        return await errorCode(() => client.query(downSql));
      } finally {
        await client.query("ROLLBACK").catch(() => undefined);
        await client.query("RESET ROLE").catch(() => undefined);
        client.release();
      }
    });
    expect(code).toBe("23514");
    const still = await e.admin.query(`SELECT to_regclass($1) AS t`, [T]);
    expect(still.rows[0]).toEqual({ t: T });
  });

  it("with no event the down drops only this table, and the up re-applies cleanly", async () => {
    if (skip()) return;
    const a = guard().admin;
    const tablesBefore = (await a.query<{ n: string }>(`SELECT count(*)::text AS n FROM pg_tables WHERE schemaname = 'public'`)).rows[0]!.n;
    await a.query(downSql);
    const gone = await a.query(`SELECT to_regclass($1) AS t`, [T]);
    expect(gone.rows[0]).toEqual({ t: null });
    const tablesAfter = (await a.query<{ n: string }>(`SELECT count(*)::text AS n FROM pg_tables WHERE schemaname = 'public'`)).rows[0]!.n;
    expect(Number(tablesAfter)).toBe(Number(tablesBefore) - 1);
    expect(await errorCode(() => a.query(upSql))).toBeNull();
    await ensureAppRole(guard());
    const back = await a.query(`SELECT relforcerowsecurity FROM pg_class WHERE relname = $1`, [T]);
    expect(back.rows[0]).toEqual({ relforcerowsecurity: true });
  });

  it("the down can be run again once the table is gone", async () => {
    if (skip()) return;
    const a = guard().admin;
    await a.query(downSql);
    expect(await errorCode(() => a.query(downSql))).toBeNull();
    expect(await errorCode(() => a.query(upSql))).toBeNull();
    await ensureAppRole(guard());
  });
});
