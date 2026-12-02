/**
 * RT-1625 (RT-914 c19357, CAT-A5-02): `0144_catalog_change_log_writer_xid`, the writer transaction id of
 * each catalog change-log row, on a real PostgreSQL 16 (Testcontainers), applied on top of every earlier
 * migration.
 *
 * Proves:
 *   - BEFORE 0144: catalog_change_log has no writer_xid;
 *   - UP: a row written before 0144 reads writer_xid 0 (no table rewrite, ordered before every live
 *     transaction); the column is NOT NULL xid8 with default pg_current_xact_id(); a change-log row written
 *     by the unchanged 0015 trigger carries the writing transaction's own id, and every row of one
 *     transaction carries the same id; a second up is a no-op;
 *   - the property the delta read relies on: a row whose writer is still running is at or above the
 *     snapshot xmin, and once it commits it is below the xmin of a later snapshot;
 *   - DOWN: drops the column only (the 0015 table, triggers and rows stay); a second down is a no-op; the
 *     up re-applies cleanly;
 *   - down and up both run as a NOSUPERUSER owner of catalog_change_log (FORCE RLS on), with the tenant
 *     GUC pre-set to '' (the deploy shape; both are catalog-only DDL that read no row).
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { PoolClient } from "pg";

import { applyMigrationsBefore, asMigrationOwner, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const ID = "0144_catalog_change_log_writer_xid";
const UP = readFileSync(resolve(DRIZZLE_DIR, `${ID}.sql`), "utf8");
const DOWN = readFileSync(resolve(DRIZZLE_DIR, `${ID}.down.sql`), "utf8");

const TENANT = "0a000000-0000-7000-8000-000000162501";
const P_OLD = "0a000000-0000-7000-8000-000000162502";
const P_NEW = "0a000000-0000-7000-8000-000000162503";
const P_TWO = "0a000000-0000-7000-8000-000000162504";
const ACTOR = "0a000000-0000-7000-8000-000000162509";

let env: PgTestEnv | null = null;
const skip = (): boolean => env === null;
function pg(): PgTestEnv {
  if (!env) throw new Error("env not initialized");
  return env;
}

/** Parent rows with foreign keys and triggers off (fixtures only), committed. */
async function fixture(sql: string, params: unknown[]): Promise<void> {
  const c = await pg().admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(sql, params);
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}

/**
 * A sellable-relevant name change: fires the 0015 trigger, which writes one change-log row. (A price
 * change would also need a tenant pricing authority row, which is beside the point here.)
 */
async function rename(c: Pick<PoolClient, "query">, productId: string, name: string): Promise<void> {
  await c.query(`UPDATE tenant_products SET name = $2 WHERE id = $1`, [productId, name]);
}

async function writerXids(productId: string): Promise<string[]> {
  const r = await pg().admin.query<{ x: string }>(
    `SELECT writer_xid::text AS x FROM catalog_change_log WHERE product_id = $1 ORDER BY sequence`,
    [productId],
  );
  return r.rows.map((row) => row.x);
}

async function hasColumn(): Promise<boolean> {
  const r = await pg().admin.query(
    `SELECT 1 FROM information_schema.columns WHERE table_name = 'catalog_change_log' AND column_name = 'writer_xid'`,
  );
  return r.rowCount === 1;
}

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) {
    // eslint-disable-next-line no-console
    console.warn(`\n[0144-catalog-change-log-writer-xid.spec] Docker NOT AVAILABLE - skipping: ${started.skipReason}\n`);
    return;
  }
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, `${ID}.sql`);
  await fixture(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'rt1625-a', 'RT1625 A')`, [TENANT]);
  await fixture(
    `INSERT INTO tenant_products
       (id, tenant_id, name, default_price, default_currency_code, is_active, tax_category, created_by, updated_by)
     VALUES ($1, $4, 'Old', '10.00', 'EGP', true, 'standard', $5, $5),
            ($2, $4, 'New', '10.00', 'EGP', true, 'standard', $5, $5),
            ($3, $4, 'Two', '10.00', 'EGP', true, 'standard', $5, $5)`,
    [P_OLD, P_NEW, P_TWO, TENANT, ACTOR],
  );
  // A change-log row written BEFORE 0144 (triggers on).
  await rename(pg().admin, P_OLD, "Old 2");
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

describe("0144: before", () => {
  it("catalog_change_log has no writer_xid", async () => {
    if (skip()) return;
    expect(await hasColumn()).toBe(false);
    expect((await pg().admin.query(`SELECT 1 FROM catalog_change_log WHERE product_id = $1`, [P_OLD])).rowCount).toBe(1);
  });
});

describe("0144: up", () => {
  beforeAll(async () => {
    if (skip()) return;
    await pg().admin.query(UP);
  });

  it("a row written before 0144 reads writer_xid 0", async () => {
    if (skip()) return;
    expect(await writerXids(P_OLD)).toEqual(["0"]);
  });

  it("the column is NOT NULL xid8 with default pg_current_xact_id()", async () => {
    if (skip()) return;
    const r = await pg().admin.query<{ type: string; notnull: boolean; def: string }>(
      `SELECT format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull,
              pg_get_expr(d.adbin, d.adrelid) AS def
         FROM pg_attribute a
         JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = 'catalog_change_log'::regclass AND a.attname = 'writer_xid'`,
    );
    expect(r.rows).toEqual([{ type: "xid8", notnull: true, def: "pg_current_xact_id()" }]);
  });

  it("a trigger-written row carries its writer's transaction id, the same for every row of one transaction", async () => {
    if (skip()) return;
    const c = await pg().admin.connect();
    try {
      await c.query("BEGIN");
      await rename(c, P_NEW, "New 2");
      await rename(c, P_TWO, "Two 2");
      const own = (await c.query<{ x: string }>(`SELECT pg_current_xact_id()::text AS x`)).rows[0]!.x;
      await c.query("COMMIT");
      expect(await writerXids(P_NEW)).toEqual([own]);
      expect(await writerXids(P_TWO)).toEqual([own]);
    } finally {
      c.release();
    }
  });

  it("a running writer's row is at or above the snapshot xmin; once committed it is below a later xmin", async () => {
    if (skip()) return;
    const writer = await pg().admin.connect();
    try {
      await writer.query("BEGIN");
      await rename(writer, P_NEW, "New 3");
      const own = BigInt((await writer.query<{ x: string }>(`SELECT pg_current_xact_id()::text AS x`)).rows[0]!.x);
      const during = await pg().admin.query<{ xmin: string }>(`SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xmin`);
      expect(BigInt(during.rows[0]!.xmin)).toBeLessThanOrEqual(own);
      await writer.query("COMMIT");
      const after = await pg().admin.query<{ xmin: string }>(`SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xmin`);
      expect(BigInt(after.rows[0]!.xmin)).toBeGreaterThan(own);
    } finally {
      writer.release();
    }
  });

  it("a second up is a no-op", async () => {
    if (skip()) return;
    await pg().admin.query(UP);
    expect(await writerXids(P_OLD)).toEqual(["0"]);
  });
});

describe("0144: down and round trip", () => {
  it("drops only the column, is re-runnable, and the up re-applies", async () => {
    if (skip()) return;
    await pg().admin.query(DOWN);
    await pg().admin.query(DOWN);
    expect(await hasColumn()).toBe(false);
    // The 0015 table, its rows and its trigger stay.
    expect((await pg().admin.query(`SELECT 1 FROM catalog_change_log WHERE product_id = $1`, [P_OLD])).rowCount).toBe(1);
    const trig = await pg().admin.query(`SELECT 1 FROM pg_trigger WHERE tgname = 'catalog_change_log_tenant_products'`);
    expect(trig.rowCount).toBe(1);
    await pg().admin.query(UP);
    expect(await hasColumn()).toBe(true);
    expect(await writerXids(P_OLD)).toEqual(["0"]);
  });
});

describe("0144: as the NOSUPERUSER migration owner", () => {
  it("down and up both run as the owner of catalog_change_log, and existing rows read 0 again", async () => {
    if (skip()) return;
    const role = "rt1625_mig_owner";
    const run = async (sql: string): Promise<void> => {
      const c = await pg().admin.connect();
      try {
        await c.query(`SET ROLE ${role}`);
        await c.query(`SELECT set_config('app.current_tenant', '', false)`);
        await c.query(sql);
      } finally {
        await c.query("ROLLBACK").catch(() => undefined);
        await c.query("RESET ROLE").catch(() => undefined);
        await c.query("RESET app.current_tenant").catch(() => undefined);
        c.release();
      }
    };
    await asMigrationOwner(pg(), { role, tables: ["catalog_change_log"], functions: [] }, async () => {
      await run(DOWN);
      expect(await hasColumn()).toBe(false);
      await run(UP);
    });
    expect(await hasColumn()).toBe(true);
    expect(await writerXids(P_OLD)).toEqual(["0"]);
  });
});
