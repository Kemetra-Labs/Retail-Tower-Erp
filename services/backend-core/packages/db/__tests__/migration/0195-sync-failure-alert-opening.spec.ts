/**
 * RTV-93: `0195_sync_failure_alert_opening` on a real PostgreSQL, over alert windows already stored (the UPGRADE path):
 *   - existing store windows are kept and only the two opening conditions may have no store;
 *   - one business-wide window is open at a time;
 *   - the down also works as a NOSUPERUSER owner under FORCE row-level security, with business windows stored.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { resolve } from "node:path";

import { applyMigrationsBefore, asMigrationOwner, runSqlFile, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0195_sync_failure_alert_opening.sql";
const UP = resolve(DRIZZLE_DIR, UP_NAME);
const DOWN = resolve(DRIZZLE_DIR, "0195_sync_failure_alert_opening.down.sql");

const TENANT = "01950000-0000-7000-8000-00000000a001";
const STORE = "01950000-0000-7000-8000-00000000a002";
const TABLES = ["sync_failure_alert_windows", "sync_failure_alert_deliveries"];

let env: PgTestEnv | null = null;

/** One open window; `store` null for a business-wide one. */
const insertWindow = (condition: string, store: string | null) =>
  env!.admin.query(
    `INSERT INTO sync_failure_alert_windows (id, tenant_id, store_id, condition_key, window_seq, failure_count)
     VALUES (gen_random_uuid(), $1, $2, $3, 1, 1)`,
    [TENANT, store, condition],
  );

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) return;
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await env.admin.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'rtv93-a', 'A')`, [TENANT]);
  await env.admin.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $2, 'A', 'A')`, [STORE, TENANT]);
  await insertWindow("sale_failed_needs_repair", STORE);
  expect(await runSqlFile(env, UP)).toBeNull();
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
});

const windows = async (): Promise<string[]> =>
  (
    await env!.admin.query<{ condition_key: string }>(
      `SELECT condition_key FROM sync_failure_alert_windows ORDER BY condition_key`,
    )
  ).rows.map((r) => r.condition_key);

describe("0195_sync_failure_alert_opening", () => {
  it("allows no store only for the opening conditions, with one of them open at a time", async () => {
    if (env === null) return;
    await expect(insertWindow("sale_failed_needs_repair", null)).rejects.toMatchObject({ code: "23514" });
    await expect(insertWindow("opening_late", STORE)).rejects.toMatchObject({ code: "23514" });
    await insertWindow("opening_late", null);
    await expect(insertWindow("opening_refused", null)).rejects.toMatchObject({ code: "23505" });
    expect(await windows()).toEqual(["opening_late", "sale_failed_needs_repair"]);
  });

  it("rolls back and re-applies as a NOSUPERUSER owner, keeping the store windows", async () => {
    if (env === null) return;
    const role = "rtv93_migration_owner";
    await asMigrationOwner(env, { role, tables: [...TABLES, "tenants", "stores"], functions: [] }, async () => {
      expect(await runSqlFile(env!, DOWN, role)).toBeNull();
      expect(await windows()).toEqual(["sale_failed_needs_repair"]);
      expect(await runSqlFile(env!, UP, role)).toBeNull();
      expect(await runSqlFile(env!, UP, role)).toBeNull();
    });
    const forced = await env.admin.query(`SELECT 1 FROM pg_class WHERE relname = ANY($1) AND relforcerowsecurity`, [TABLES]);
    expect(forced.rowCount).toBe(2);
  });
});
