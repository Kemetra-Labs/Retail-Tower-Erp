/**
 * RTV-153: `0198_sync_failure_alert_waiting` on a real PostgreSQL, over alert windows already stored (the UPGRADE path):
 *   - existing windows are kept; a till is named by the till conditions and only by them, and only a till of the store;
 *   - one window is open per store and condition, and per till for the till conditions;
 *   - the down also works as a NOSUPERUSER owner under FORCE row-level security, with till windows stored.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { resolve } from "node:path";

import { applyMigrationsBefore, asMigrationOwner, runSqlFile, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0198_sync_failure_alert_waiting.sql";
const UP = resolve(DRIZZLE_DIR, UP_NAME);
const DOWN = resolve(DRIZZLE_DIR, "0198_sync_failure_alert_waiting.down.sql");

const TENANT = "01980000-0000-7000-8000-00000000a001";
const STORE = "01980000-0000-7000-8000-00000000a002";
const OTHER_STORE = "01980000-0000-7000-8000-00000000a003";
const TILL_1 = "01980000-0000-7000-8000-00000000a011";
const TILL_2 = "01980000-0000-7000-8000-00000000a012";
const TABLES = ["sync_failure_alert_windows", "sync_failure_alert_deliveries"];

let env: PgTestEnv | null = null;

const insertWindow = (condition: string, store: string | null, till: string | null, seq = 1) =>
  env!.admin.query(
    `INSERT INTO sync_failure_alert_windows (id, tenant_id, store_id, condition_key, window_seq, failure_count, device_id)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, 1, $5)`,
    [TENANT, store, condition, seq, till],
  );

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) return;
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await env.admin.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'rtv153-a', 'A')`, [TENANT]);
  await env.admin.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $3, 'A', 'A'), ($2, $3, 'B', 'B')`, [
    STORE,
    OTHER_STORE,
    TENANT,
  ]);
  await env.admin.query(
    `INSERT INTO devices (id, tenant_id, store_id, token_hash) VALUES ($1, $3, $4, '\\x01'), ($2, $3, $4, '\\x02')`,
    [TILL_1, TILL_2, TENANT, STORE],
  );
  await env.admin.query(
    `INSERT INTO sync_failure_alert_windows (id, tenant_id, store_id, condition_key, window_seq, failure_count)
     VALUES (gen_random_uuid(), $1, $2, 'sale_failed_needs_repair', 1, 1),
            (gen_random_uuid(), $1, NULL, 'opening_late', 1, 1)`,
    [TENANT, STORE],
  );
  expect(await runSqlFile(env, UP)).toBeNull();
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
});

const windows = async (): Promise<string[]> =>
  (
    await env!.admin.query<{ condition_key: string }>(
      `SELECT condition_key FROM sync_failure_alert_windows ORDER BY condition_key, window_seq`,
    )
  ).rows.map((r) => r.condition_key);

describe("0198_sync_failure_alert_waiting", () => {
  it("names a till only for the till conditions, and only a till of that store", async () => {
    if (env === null) return;
    await expect(insertWindow("till_silent", STORE, null)).rejects.toMatchObject({ code: "23514" });
    await expect(insertWindow("posting_waiting", STORE, TILL_1)).rejects.toMatchObject({ code: "23514" });
    await expect(insertWindow("till_silent", OTHER_STORE, TILL_1)).rejects.toMatchObject({ code: "23503" });
  });

  it("keeps one open window per store and condition, and per till", async () => {
    if (env === null) return;
    await insertWindow("till_silent", STORE, TILL_1);
    await insertWindow("till_silent", STORE, TILL_2);
    await expect(insertWindow("till_silent", STORE, TILL_1, 2)).rejects.toMatchObject({ code: "23505" });
    await insertWindow("posting_waiting", STORE, null);
    await expect(insertWindow("posting_waiting", STORE, null, 2)).rejects.toMatchObject({ code: "23505" });
    await expect(insertWindow("sale_failed_needs_repair", STORE, null, 2)).rejects.toMatchObject({ code: "23505" });
  });

  it("rolls back and re-applies as a NOSUPERUSER owner, keeping the older windows", async () => {
    if (env === null) return;
    const role = "rtv153_migration_owner";
    await asMigrationOwner(env, { role, tables: [...TABLES, "tenants", "stores", "devices"], functions: [] }, async () => {
      expect(await runSqlFile(env!, DOWN, role)).toBeNull();
      expect(await windows()).toEqual(["opening_late", "sale_failed_needs_repair"]);
      expect(await runSqlFile(env!, UP, role)).toBeNull();
      expect(await runSqlFile(env!, UP, role)).toBeNull();
    });
    const forced = await env.admin.query(`SELECT 1 FROM pg_class WHERE relname = ANY($1) AND relforcerowsecurity`, [TABLES]);
    expect(forced.rowCount).toBe(2);
  });
});
