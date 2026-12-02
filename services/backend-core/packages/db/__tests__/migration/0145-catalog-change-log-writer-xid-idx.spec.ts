/**
 * RT-1625: `0145_catalog_change_log_writer_xid_idx`, the commit-safe delta-read index of
 * catalog_change_log on (tenant_id, writer_xid, sequence), built CONCURRENTLY.
 *
 * Applies every migration before 0145 (0144 included) against a real PostgreSQL, applies 0145 exactly as
 * the runner does (one `query()` per file), and proves:
 *   - up and down are each a single CONCURRENTLY statement with no transaction control;
 *   - the index is valid and on (tenant_id, writer_xid, sequence);
 *   - the down drops only this index, keeps the 0144 column and the 0015 index, is re-runnable, and
 *     round-trips with up.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { sqlStatements } from "../_helpers/migration-sql";
import { expectSingleConcurrentStatement, indexState, migrationPath } from "../_helpers/concurrent-index-migration";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const ID = "0145_catalog_change_log_writer_xid_idx";
const INDEX = "idx_catalog_change_log_tenant_writer_xid";
const UP = migrationPath(ID, "up");
const DOWN = migrationPath(ID, "down");

let env: PgTestEnv | null = null;
const skip = (): boolean => env === null;
function pg(): PgTestEnv {
  if (!env) throw new Error("env not initialized");
  return env;
}

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) {
    // eslint-disable-next-line no-console
    console.warn(`\n[0145-catalog-change-log-writer-xid-idx.spec] Docker NOT AVAILABLE - skipping: ${started.skipReason}\n`);
    return;
  }
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, `${ID}.sql`);
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

describe("0145: file shape", () => {
  it("up and down are each one CONCURRENTLY statement with no transaction control", () => {
    expectSingleConcurrentStatement(UP);
    expectSingleConcurrentStatement(DOWN);
    // No IF NOT EXISTS on the build: an invalid leftover must fail loudly, never be skipped.
    expect(sqlStatements(UP)[0]).not.toMatch(/IF NOT EXISTS/);
  });
});

describe("0145: the index", () => {
  it("does not exist before 0145, and is valid and on (tenant_id, writer_xid, sequence) after it", async () => {
    if (skip()) return;
    expect(await indexState(pg().admin, INDEX)).toBeNull();
    await pg().admin.query(readFileSync(UP, "utf8"));
    expect(await indexState(pg().admin, INDEX)).toEqual({
      valid: true,
      def: `CREATE INDEX ${INDEX} ON public.catalog_change_log USING btree (tenant_id, writer_xid, sequence)`,
    });
  });
});

describe("0145: down and round trip", () => {
  it("drops only its index, keeps the 0144 column and the 0015 index, is re-runnable, and the up re-adds it", async () => {
    if (skip()) return;
    await pg().admin.query(readFileSync(DOWN, "utf8"));
    await pg().admin.query(readFileSync(DOWN, "utf8"));
    expect(await indexState(pg().admin, INDEX)).toBeNull();
    const column = await pg().admin.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = 'catalog_change_log' AND column_name = 'writer_xid'`,
    );
    expect(column.rowCount).toBe(1);
    expect((await indexState(pg().admin, "idx_catalog_change_log_tenant_sequence"))?.valid).toBe(true);
    await pg().admin.query(readFileSync(UP, "utf8"));
    expect((await indexState(pg().admin, INDEX))?.valid).toBe(true);
  });
});
