/**
 * RT-1634 (RT-1491 slice A, Gap 4): `0146_stock_movements_writer_xid_count_cut_snapshot` on a real
 * PostgreSQL 16 (Testcontainers), applied on top of every earlier migration.
 *
 * Proves:
 *   - BEFORE 0146: stock_movements has no writer_xid and count_sessions has no cut_snapshot;
 *   - UP: a movement written before 0146 reads writer_xid 0 and is visible in any snapshot (it stays counted
 *     exactly as before); the column is NOT NULL xid8 with default pg_current_xact_id(); cut_snapshot is a
 *     nullable pg_snapshot; a new movement carries its writer's transaction id; a second up is a no-op;
 *   - the property the Count Cut relies on: a movement whose writer is still running when a snapshot is
 *     taken is NOT visible in that snapshot, even after it commits (so the cut neither counts it nor misses
 *     it as late), and IS visible in a snapshot taken after the commit;
 *   - DOWN: drops both columns only (rows stay); a second down is a no-op; the up re-applies cleanly;
 *   - down and up both run as a NOSUPERUSER owner of the two tables (FORCE RLS on), with the tenant GUC
 *     pre-set to '' (the deploy shape; both are catalog-only DDL that read no row).
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { PoolClient } from "pg";

import { applyMigrationsBefore, asMigrationOwner, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const ID = "0146_stock_movements_writer_xid_count_cut_snapshot";
const UP = readFileSync(resolve(DRIZZLE_DIR, `${ID}.sql`), "utf8");
const DOWN = readFileSync(resolve(DRIZZLE_DIR, `${ID}.down.sql`), "utf8");

const TENANT = "0a000000-0000-7000-8000-000000163401";
const STORE = "0a000000-0000-7000-8000-000000163402";
const ACTOR = "0a000000-0000-7000-8000-000000163409";
const LOCATION = "0a000000-0000-7000-8000-000000163408";
const M_OLD = "0a000000-0000-7000-8000-000000163411";
const M_NEW = "0a000000-0000-7000-8000-000000163412";
const M_RUNNING = "0a000000-0000-7000-8000-000000163413";

let env: PgTestEnv | null = null;
const skip = (): boolean => env === null;
function pg(): PgTestEnv {
  if (!env) throw new Error("env not initialized");
  return env;
}

/**
 * One movement with foreign keys and triggers off (a fixture only), through `c` (an open transaction when
 * given, so the writer can stay running), committed at once otherwise.
 */
async function movement(id: string, c?: Pick<PoolClient, "query">): Promise<void> {
  const sql = `INSERT INTO stock_movements
                 (id, tenant_id, store_id, movement_type, quantity, stocking_unit, occurred_at, created_by,
                  stock_location_id, inventory_status)
               VALUES ($1, $2, $3, 'inbound', 1, 'each', now(), $4, $5, 'sellable')`;
  const params = [id, TENANT, STORE, ACTOR, LOCATION];
  if (c) {
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(sql, params);
    return;
  }
  const own = await pg().admin.connect();
  try {
    await own.query("BEGIN");
    await own.query("SET LOCAL session_replication_role = replica");
    await own.query(sql, params);
    await own.query("COMMIT");
  } catch (err) {
    await own.query("ROLLBACK");
    throw err;
  } finally {
    own.release();
  }
}

async function writerXid(id: string): Promise<string> {
  const r = await pg().admin.query<{ x: string }>(`SELECT writer_xid::text AS x FROM stock_movements WHERE id = $1`, [id]);
  return r.rows[0]!.x;
}

async function visibleIn(id: string, snapshot: string): Promise<boolean> {
  const r = await pg().admin.query<{ v: boolean }>(
    `SELECT pg_visible_in_snapshot(writer_xid, $2::pg_snapshot) AS v FROM stock_movements WHERE id = $1`,
    [id, snapshot],
  );
  return r.rows[0]!.v;
}

async function snapshotNow(): Promise<string> {
  return (await pg().admin.query<{ s: string }>(`SELECT pg_current_snapshot()::text AS s`)).rows[0]!.s;
}

async function columns(): Promise<string[]> {
  const r = await pg().admin.query<{ c: string }>(
    `SELECT table_name || '.' || column_name AS c FROM information_schema.columns
      WHERE (table_name = 'stock_movements' AND column_name = 'writer_xid')
         OR (table_name = 'count_sessions' AND column_name = 'cut_snapshot')
      ORDER BY 1`,
  );
  return r.rows.map((row) => row.c);
}

const BOTH = ["count_sessions.cut_snapshot", "stock_movements.writer_xid"];

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) {
    // eslint-disable-next-line no-console
    console.warn(`\n[0146-stock-movements-writer-xid-count-cut-snapshot.spec] Docker NOT AVAILABLE - skipping: ${started.skipReason}\n`);
    return;
  }
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, `${ID}.sql`);
  // A movement written BEFORE 0146.
  await movement(M_OLD);
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

describe("0146: before", () => {
  it("has neither column", async () => {
    if (skip()) return;
    expect(await columns()).toEqual([]);
  });
});

describe("0146: up", () => {
  beforeAll(async () => {
    if (skip()) return;
    await pg().admin.query(UP);
  });

  it("a movement written before 0146 reads writer_xid 0 and is visible in any snapshot", async () => {
    if (skip()) return;
    expect(await writerXid(M_OLD)).toBe("0");
    expect(await visibleIn(M_OLD, await snapshotNow())).toBe(true);
  });

  it("writer_xid is NOT NULL xid8 with default pg_current_xact_id(); cut_snapshot is a nullable pg_snapshot", async () => {
    if (skip()) return;
    const r = await pg().admin.query<{ c: string; type: string; notnull: boolean; def: string | null }>(
      `SELECT a.attname AS c, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull,
              pg_get_expr(d.adbin, d.adrelid) AS def
         FROM pg_attribute a
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE (a.attrelid = 'stock_movements'::regclass AND a.attname = 'writer_xid')
           OR (a.attrelid = 'count_sessions'::regclass AND a.attname = 'cut_snapshot')
        ORDER BY 1`,
    );
    expect(r.rows).toEqual([
      { c: "cut_snapshot", type: "pg_snapshot", notnull: false, def: null },
      { c: "writer_xid", type: "xid8", notnull: true, def: "pg_current_xact_id()" },
    ]);
  });

  it("a new movement carries its writer's transaction id", async () => {
    if (skip()) return;
    const c = await pg().admin.connect();
    try {
      await c.query("BEGIN");
      await movement(M_NEW, c);
      const own = (await c.query<{ x: string }>(`SELECT pg_current_xact_id()::text AS x`)).rows[0]!.x;
      await c.query("COMMIT");
      expect(await writerXid(M_NEW)).toBe(own);
    } finally {
      c.release();
    }
  });

  it("a writer running at a snapshot stays invisible in it after committing, and is visible in a later one", async () => {
    if (skip()) return;
    const writer = await pg().admin.connect();
    let during = "";
    try {
      await writer.query("BEGIN");
      await movement(M_RUNNING, writer);
      during = await snapshotNow();
      await writer.query("COMMIT");
    } finally {
      writer.release();
    }
    expect(await visibleIn(M_RUNNING, during)).toBe(false);
    expect(await visibleIn(M_RUNNING, await snapshotNow())).toBe(true);
  });

  it("a second up is a no-op", async () => {
    if (skip()) return;
    await pg().admin.query(UP);
    expect(await writerXid(M_OLD)).toBe("0");
    expect(await columns()).toEqual(BOTH);
  });
});

describe("0146: down and round trip", () => {
  it("drops only the two columns, is re-runnable, and the up re-applies", async () => {
    if (skip()) return;
    await pg().admin.query(DOWN);
    await pg().admin.query(DOWN);
    expect(await columns()).toEqual([]);
    expect((await pg().admin.query(`SELECT 1 FROM stock_movements WHERE id = ANY($1::uuid[])`, [[M_OLD, M_NEW]])).rowCount).toBe(2);
    await pg().admin.query(UP);
    expect(await columns()).toEqual(BOTH);
    expect(await writerXid(M_NEW)).toBe("0"); // re-applied: every existing row reads 0 again
  });
});

describe("0146: as the NOSUPERUSER migration owner", () => {
  it("down and up both run as the owner of both tables", async () => {
    if (skip()) return;
    const role = "rt1634_mig_owner";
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
    await asMigrationOwner(pg(), { role, tables: ["stock_movements", "count_sessions"], functions: [] }, async () => {
      await run(DOWN);
      expect(await columns()).toEqual([]);
      await run(UP);
    });
    expect(await columns()).toEqual(BOTH);
    expect(await writerXid(M_OLD)).toBe("0");
  });
});
