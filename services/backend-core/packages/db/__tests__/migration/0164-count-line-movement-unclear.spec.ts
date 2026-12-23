/**
 * RTV-37: `0164_count_line_movement_unclear` on a real PostgreSQL 16 (Testcontainers), applied on top of every
 * earlier migration.
 *
 * Proves:
 *   - BEFORE 0164: a line refuses `count_line_movement_unclear` and count_sessions has no submit_snapshot;
 *   - UP: the new value and every old one are allowed, any other is still refused, rows written before stay as
 *     they are, submit_snapshot is a nullable pg_snapshot with no default; a second up is a no-op;
 *   - DOWN: refuses, and changes nothing, while a line holds the new value; afterwards it restores the old CHECK
 *     and drops the column; a second down is a no-op and the up re-applies;
 *   - down and up run as a NOSUPERUSER owner under FORCE RLS with the tenant GUC pre-set to '' (the deploy
 *     shape), and the refusal still sees a row that RLS hides from that owner.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asMigrationOwner, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const ID = "0164_count_line_movement_unclear";
const UP = readFileSync(resolve(DRIZZLE_DIR, `${ID}.sql`), "utf8");
const DOWN = readFileSync(resolve(DRIZZLE_DIR, `${ID}.down.sql`), "utf8");

const NEW_CODE = "count_line_movement_unclear";
const OLD_CODES = ["count_up_without_valuation_history", "count_line_unmapped", "count_line_uom_mismatch"];
const CHECK_VIOLATION = { code: "23514", constraint: "count_session_lines_refusal_allowed" };

const TENANT = "0a000000-0000-7000-8000-000000370001";
const STORE = "0a000000-0000-7000-8000-000000370002";
const SESSION = "0a000000-0000-7000-8000-000000370003";
const PRODUCT = "0a000000-0000-7000-8000-000000370004";
const ACTOR = "0a000000-0000-7000-8000-000000370005";

let env: PgTestEnv | null = null;
const skip = (): boolean => env === null;
function pg(): PgTestEnv {
  if (!env) throw new Error("env not initialized");
  return env;
}

/** One open session with one line. Foreign keys are off (a fixture only); CHECK constraints are not. */
async function seedLine(): Promise<void> {
  const c = await pg().admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(
      `INSERT INTO count_sessions (id, tenant_id, store_id, state, scope_product_ids, opened_by)
       VALUES ($1, $2, $3, 'open', ARRAY[$4::uuid], $5)`,
      [SESSION, TENANT, STORE, PRODUCT, ACTOR],
    );
    await c.query(
      `INSERT INTO count_session_lines (session_id, tenant_id, store_id, tenant_product_ref) VALUES ($1, $2, $3, $4)`,
      [SESSION, TENANT, STORE, PRODUCT],
    );
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}

const setCode = (value: string | null): Promise<unknown> =>
  pg().admin.query(`UPDATE count_session_lines SET refusal_code = $2 WHERE session_id = $1`, [SESSION, value]);

async function storedCode(): Promise<string | null> {
  const r = await pg().admin.query<{ c: string | null }>(
    `SELECT refusal_code AS c FROM count_session_lines WHERE session_id = $1`,
    [SESSION],
  );
  return r.rows[0]!.c;
}

async function snapshotColumn(): Promise<Array<{ type: string; notnull: boolean; hasdef: boolean }>> {
  const r = await pg().admin.query<{ type: string; notnull: boolean; hasdef: boolean }>(
    `SELECT format_type(atttypid, atttypmod) AS type, attnotnull AS notnull, atthasdef AS hasdef
       FROM pg_attribute
      WHERE attrelid = 'count_sessions'::regclass AND attname = 'submit_snapshot' AND NOT attisdropped`,
  );
  return r.rows;
}

/** Run a whole migration file on one connection, which is left clean when the file refuses. */
async function runFile(sql: string, role?: string): Promise<void> {
  const c = await pg().admin.connect();
  try {
    if (role) {
      await c.query(`SET ROLE ${role}`);
      await c.query(`SELECT set_config('app.current_tenant', '', false)`);
    }
    await c.query(sql);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.query("RESET ROLE").catch(() => undefined);
    await c.query("RESET app.current_tenant").catch(() => undefined);
    c.release();
  }
}

const APPLIED = [{ type: "pg_snapshot", notnull: false, hasdef: false }];

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) {
    // eslint-disable-next-line no-console
    console.warn(`\n[0164-count-line-movement-unclear.spec] Docker NOT AVAILABLE - skipping: ${started.skipReason}\n`);
    return;
  }
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, `${ID}.sql`);
  await seedLine();
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

describe("0164: before", () => {
  it("refuses the new value and has no submit_snapshot", async () => {
    if (skip()) return;
    await expect(setCode(NEW_CODE)).rejects.toMatchObject(CHECK_VIOLATION);
    expect(await snapshotColumn()).toEqual([]);
  });
});

describe("0164: up", () => {
  beforeAll(async () => {
    if (skip()) return;
    await setCode("count_line_unmapped");
    await runFile(UP);
  });

  it("keeps a line refused before it, and adds a nullable pg_snapshot with no default", async () => {
    if (skip()) return;
    expect(await storedCode()).toBe("count_line_unmapped");
    expect(await snapshotColumn()).toEqual(APPLIED);
  });

  it.each([...OLD_CODES, NEW_CODE, null])("allows %s", async (value) => {
    if (skip()) return;
    await setCode(value);
    expect(await storedCode()).toBe(value);
  });

  it("still refuses any other value", async () => {
    if (skip()) return;
    await expect(setCode("something_else")).rejects.toMatchObject(CHECK_VIOLATION);
  });

  it("a second up is a no-op", async () => {
    if (skip()) return;
    await setCode(NEW_CODE);
    await runFile(UP);
    expect(await storedCode()).toBe(NEW_CODE);
    expect(await snapshotColumn()).toEqual(APPLIED);
  });
});

describe("0164: down and round trip", () => {
  it("refuses and changes nothing while a line holds the new value", async () => {
    if (skip()) return;
    await setCode(NEW_CODE);
    await expect(runFile(DOWN)).rejects.toMatchObject(CHECK_VIOLATION);
    expect(await storedCode()).toBe(NEW_CODE);
    expect(await snapshotColumn()).toEqual(APPLIED);
  });

  it("otherwise restores the old CHECK, is re-runnable, and the up re-applies", async () => {
    if (skip()) return;
    await setCode(null);
    await runFile(DOWN);
    await runFile(DOWN);
    expect(await snapshotColumn()).toEqual([]);
    await expect(setCode(NEW_CODE)).rejects.toMatchObject(CHECK_VIOLATION);
    await setCode("count_line_uom_mismatch");
    await runFile(UP);
    expect(await snapshotColumn()).toEqual(APPLIED);
    expect(await storedCode()).toBe("count_line_uom_mismatch");
  });
});

describe("0164: as the NOSUPERUSER migration owner", () => {
  it("down still refuses on a row RLS hides; without one, down and up both run", async () => {
    if (skip()) return;
    const role = "rtv37_mig_owner";
    await setCode(NEW_CODE);
    await asMigrationOwner(pg(), { role, tables: ["count_sessions", "count_session_lines"], functions: [] }, async () => {
      await expect(runFile(DOWN, role)).rejects.toMatchObject(CHECK_VIOLATION);
      await setCode(null);
      await runFile(DOWN, role);
      expect(await snapshotColumn()).toEqual([]);
      await runFile(UP, role);
    });
    expect(await snapshotColumn()).toEqual(APPLIED);
    await setCode(NEW_CODE);
    expect(await storedCode()).toBe(NEW_CODE);
  });
});
