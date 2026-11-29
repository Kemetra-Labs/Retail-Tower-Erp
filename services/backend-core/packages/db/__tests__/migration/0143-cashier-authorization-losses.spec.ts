/**
 * RT-1621: `0143_cashier_authorization_losses` migration test (design RT-1620 option 4; owner approval RT-1621
 * comment 19305).
 *
 * Validates `packages/db/drizzle/0143_cashier_authorization_losses.sql` (+ `.down.sql`) on a real PostgreSQL
 * (Testcontainers), applied on top of every earlier migration with tenants, stores and users already present (the
 * UPGRADE path):
 *   - no backfill: the table is empty after the migration;
 *   - FORCE RLS and the exact policy set (SELECT, INSERT; no UPDATE, no DELETE);
 *   - the CHECK on `cause`, the primary key (one marker per instant) and the same-tenant store foreign key;
 *   - RLS as the NOBYPASSRLS app role: own tenant only for read and insert; an empty GUC sees nothing (no 22P02);
 *     no update and no delete;
 *   - as a NOSUPERUSER owner under FORCE RLS with the GUC pre-set to '' (the empty-GUC cast case);
 *   - the down refuses while any marker exists (it would fail open), also as a NOSUPERUSER owner under FORCE RLS,
 *     drops only this table otherwise, and the up re-applies cleanly.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { PoolClient } from "pg";

import { applyMigrationsBefore, asApp, asMigrationOwner, errorCode } from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0143_cashier_authorization_losses.sql";
const UP_PATH = resolve(DRIZZLE_DIR, UP_NAME);
const DOWN_PATH = resolve(DRIZZLE_DIR, "0143_cashier_authorization_losses.down.sql");

const id = (n: string): string => `16210000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const STORE_A = id("0a101");
const STORE_B = id("0b101");
const CASHIER_A = id("0a0c1");
const CASHIER_B = id("0b0c1");

const T = "cashier_authorization_losses";
const INSERT = `INSERT INTO ${T} (tenant_id, store_id, user_id, lost_at, cause) VALUES ($1, $2, $3, $4, $5)`;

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
       ($1, 'loss-a', 'Loss A', 'USD'), ($2, 'loss-b', 'Loss B', 'USD')`,
    [TENANT_A, TENANT_B],
  );
  await pgEnv.admin.query(
    `INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $3, 'a1', 'A1'), ($2, $4, 'b1', 'B1')`,
    [STORE_A, STORE_B, TENANT_A, TENANT_B],
  );
  await pgEnv.admin.query(
    `INSERT INTO users (id, email, password_hash) VALUES
       ($1, 'loss-cashier-a@fixture.invalid', NULL), ($2, 'loss-cashier-b@fixture.invalid', NULL)`,
    [CASHIER_A, CASHIER_B],
  );
}

/** A marker for (tenant, store, user), written as the superuser (fixtures). */
function insertRow(pgEnv: PgTestEnv, tenant: string, store: string, user: string, cause = "role_ineligible"): Promise<unknown> {
  return pgEnv.admin.query(INSERT, [tenant, store, user, new Date("2026-11-29T10:00:00Z"), cause]);
}

/** Run `work` as the app role with the tenant GUC; rolls back. */
function asTenant<T2>(tenant: string | null, work: (c: PoolClient) => Promise<T2>): Promise<T2> {
  return asApp(guard(), tenant, work);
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
      console.warn(`\n[0143-cashier-authorization-losses.spec] Docker NOT AVAILABLE, skipping. Reason: ${dockerSkipReason}\n`);
      return;
    }
    throw new Error(`Container start failed: ${dockerSkipReason}`);
  }
  upSql = readFileSync(UP_PATH, "utf8");
  downSql = readFileSync(DOWN_PATH, "utf8");
  await env.admin.query(upSql);
  // Re-grant AFTER 0143: ensureAppRole's GRANT ON ALL TABLES only covers tables that exist at grant time.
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

describe("0143: files exist", () => {
  it("up + down migration files are present", () => {
    expect(existsSync(UP_PATH)).toBe(true);
    expect(existsSync(DOWN_PATH)).toBe(true);
  });
});

describe("0143: no backfill", () => {
  it("the table is empty after the migration (losses before it are unknowable)", async () => {
    if (skip()) return;
    const r = await guard().admin.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${T}`);
    expect(r.rows[0]!.n).toBe("0");
  });
});

describe("0143: table and policies", () => {
  it("has RLS enabled + forced and exactly SELECT and INSERT policies", async () => {
    if (skip()) return;
    const a = guard().admin;
    const t = await a.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, [T]);
    expect(t.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const pol = await a.query<{ cmd: string }>(`SELECT cmd FROM pg_policies WHERE tablename = $1`, [T]);
    expect(pol.rows.map((r) => r.cmd).sort()).toEqual(["INSERT", "SELECT"]);
  });
});

describe("0143: constraints", () => {
  it("accepts only role_ineligible / store_not_accessible (23514)", async () => {
    if (skip()) return;
    await expectCode(insertRow(guard(), TENANT_A, STORE_A, CASHIER_A, "membership_revoked"), "23514");
    await insertRow(guard(), TENANT_A, STORE_A, CASHIER_A, "store_not_accessible");
  });

  it("one marker per tenant, store, user and instant (23505)", async () => {
    if (skip()) return;
    await insertRow(guard(), TENANT_A, STORE_A, CASHIER_A);
    await expectCode(insertRow(guard(), TENANT_A, STORE_A, CASHIER_A), "23505");
  });

  it("the store must belong to the row's own tenant, and the tenant and user must exist (23503)", async () => {
    if (skip()) return;
    await expectCode(insertRow(guard(), TENANT_A, STORE_B, CASHIER_A), "23503");
    await expectCode(insertRow(guard(), id("0d999"), STORE_A, CASHIER_A), "23503");
    await expectCode(insertRow(guard(), TENANT_A, STORE_A, id("0d998")), "23503");
  });
});

describe("0143: tenant isolation under FORCE RLS as the app role", () => {
  const AT = new Date("2026-11-29T11:00:00Z");

  it("a tenant reads only its own rows, and an unset or empty GUC reads nothing (no 22P02)", async () => {
    if (skip()) return;
    await insertRow(guard(), TENANT_A, STORE_A, CASHIER_A);
    await insertRow(guard(), TENANT_B, STORE_B, CASHIER_B);
    const own = await asTenant(TENANT_A, (c) => c.query(`SELECT tenant_id, user_id FROM ${T}`));
    expect(own.rows).toEqual([{ tenant_id: TENANT_A, user_id: CASHIER_A }]);
    expect((await asTenant(null, (c) => c.query(`SELECT 1 FROM ${T}`))).rows).toEqual([]);
    expect((await asTenant("", (c) => c.query(`SELECT 1 FROM ${T}`))).rows).toEqual([]);
  });

  it("a tenant writes its own marker but never one for another tenant (RLS 42501), nor with an empty GUC", async () => {
    if (skip()) return;
    const own = await asTenant(TENANT_A, (c) => c.query(INSERT, [TENANT_A, STORE_A, CASHIER_A, AT, "role_ineligible"]));
    expect(own.rowCount).toBe(1);
    await expectCode(asTenant(TENANT_A, (c) => c.query(INSERT, [TENANT_B, STORE_B, CASHIER_B, AT, "role_ineligible"])), "42501");
    await expectCode(asTenant("", (c) => c.query(INSERT, [TENANT_A, STORE_A, CASHIER_A, AT, "role_ineligible"])), "42501");
  });

  it("no marker can be changed or deleted by the app role (no UPDATE, no DELETE policy)", async () => {
    if (skip()) return;
    await insertRow(guard(), TENANT_A, STORE_A, CASHIER_A);
    const upd = await asTenant(TENANT_A, (c) => c.query(`UPDATE ${T} SET lost_at = now() WHERE tenant_id = $1`, [TENANT_A]));
    expect(upd.rowCount).toBe(0);
    const del = await asTenant(TENANT_A, (c) => c.query(`DELETE FROM ${T} WHERE tenant_id = $1`, [TENANT_A]));
    expect(del.rowCount).toBe(0);
    const kept = await guard().admin.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${T}`);
    expect(kept.rows[0]!.n).toBe("1");
  });
});

describe("0143: down and up again", () => {
  it("reads as a NOSUPERUSER owner under FORCE RLS with the GUC pre-set to ''", async () => {
    if (skip()) return;
    const e = guard();
    await asMigrationOwner(e, { role: "mig_owner_0143", tables: [T], functions: [] }, async () => {
      const client = await e.admin.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL ROLE mig_owner_0143");
        await client.query("SELECT set_config('app.current_tenant', '', true)");
        const r = await client.query(`SELECT count(*)::int AS n FROM ${T}`);
        expect(r.rows[0]).toEqual({ n: 0 });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });
  });

  it("the down refuses while any marker exists, so a rollback never fails open (23514)", async () => {
    if (skip()) return;
    await insertRow(guard(), TENANT_A, STORE_A, CASHIER_A);
    await expectCode(guard().admin.query(downSql), "23514");
    const still = await guard().admin.query(`SELECT to_regclass($1) AS t`, [T]);
    expect(still.rows[0]).toEqual({ t: T });
  });

  it("the down refuses as a NOSUPERUSER owner under FORCE RLS too (a bare count would see no rows and fail open)", async () => {
    if (skip()) return;
    await insertRow(guard(), TENANT_B, STORE_B, CASHIER_B);
    const e = guard();
    const owner = { role: "rt1621_migration_owner", tables: [T, "tenants"], functions: [] };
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

  it("with no marker the down drops only this table, and the up re-applies cleanly", async () => {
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
