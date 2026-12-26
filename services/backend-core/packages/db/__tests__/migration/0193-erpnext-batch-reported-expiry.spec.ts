/**
 * RTV-131: `0193_erpnext_batch_reported_expiry` on a real PostgreSQL, over stock runs already stored (the UPGRADE path):
 *   - each batch takes the newest date of a complete stock-run report; an incomplete report says nothing;
 *   - the down removes the columns and the up re-applies, also as a NOSUPERUSER owner under FORCE row-level security.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { resolve } from "node:path";

import { applyMigrationsBefore, asMigrationOwner, runSqlFile, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0193_erpnext_batch_reported_expiry.sql";
const UP = resolve(DRIZZLE_DIR, UP_NAME);
const DOWN = resolve(DRIZZLE_DIR, "0193_erpnext_batch_reported_expiry.down.sql");

const TENANT = "01930000-0000-7000-8000-00000000a001";
const STORE = "01930000-0000-7000-8000-00000000a002";
const PRODUCT = "01930000-0000-7000-8000-00000000a003";
const ACTOR = "01930000-0000-7000-8000-00000000a004";
const TABLES = ["erpnext_tracking_map", "erpnext_reconciliation_run"];

let env: PgTestEnv | null = null;

/** A completed stock run whose report lists `batches`, read at `readAt`. */
async function run(readAt: string, batches: Record<string, string | null>, complete = true): Promise<void> {
  const entries = [
    {
      tracking: {
        batches: Object.entries(batches).map(([name, expiryDate]) => ({ batchRef: { name }, expiryDate })),
      },
    },
  ];
  await env!.admin.query(
    `INSERT INTO erpnext_reconciliation_run (id, tenant_id, store_id, kind, trigger, status, finished_at, summary)
     VALUES (gen_random_uuid(), $1, $2, 'stock', 'on_demand', 'completed', now(), $3::jsonb)`,
    [TENANT, STORE, JSON.stringify({ bin_view_report: { entries, readAt, complete } })],
  );
}

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) return;
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await env.admin.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'be-a', 'A')`, [TENANT]);
  await env.admin.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $2, 'A', 'A')`, [STORE, TENANT]);
  await env.admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by, tracking_mode)
     VALUES ($1, $2, 'P', 'standard', $3, $3, 'batch')`,
    [PRODUCT, TENANT, ACTOR],
  );
  for (const ref of ["MOVED", "NO-DATE", "NEVER-LISTED"]) {
    await env.admin.query(
      `WITH i AS (
         INSERT INTO tracking_identities (tenant_id, tenant_product_ref, kind, code)
         VALUES ($1, $2, 'batch', $3) RETURNING id)
       INSERT INTO erpnext_tracking_map (tenant_id, tracking_identity_id, kind, erpnext_ref)
       SELECT $1, id, 'batch', $3 FROM i`,
      [TENANT, PRODUCT, ref],
    );
  }
  await run("2026-01-02T00:00:00Z", { MOVED: "2027-02-01", "NO-DATE": null });
  await run("2026-01-01T00:00:00Z", { MOVED: "2027-09-01" });
  await run("2026-01-03T00:00:00Z", { MOVED: "2027-12-01" }, false);
  expect(await runSqlFile(env, UP)).toBeNull();
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
});

const dates = async (): Promise<Record<string, [string | null, boolean]>> => {
  const r = await env!.admin.query<{ ref: string; date: string | null; read: boolean }>(
    `SELECT erpnext_ref AS ref, erp_expiry_date::text AS date, erp_expiry_read_at IS NOT NULL AS read
       FROM erpnext_tracking_map`,
  );
  return Object.fromEntries(r.rows.map((x) => [x.ref, [x.date, x.read]]));
};

const forced = async (): Promise<number> =>
  (await env!.admin.query(`SELECT 1 FROM pg_class WHERE relname = ANY($1) AND relforcerowsecurity`, [TABLES])).rowCount ?? 0;

const BACKFILLED = { MOVED: ["2027-02-01", true], "NO-DATE": [null, true], "NEVER-LISTED": [null, false] };

describe("0193_erpnext_batch_reported_expiry", () => {
  it("takes each batch's newest complete read and keeps row-level security forced", async () => {
    if (env === null) return;
    expect(await dates()).toEqual(BACKFILLED);
    expect(await forced()).toBe(2);
  });

  it("rolls back and re-applies as a NOSUPERUSER owner", async () => {
    if (env === null) return;
    const role = "rtv131_migration_owner";
    await asMigrationOwner(env, { role, tables: [...TABLES, "tenants"], functions: [] }, async () => {
      expect(await runSqlFile(env!, DOWN, role)).toBeNull();
      expect(await forced()).toBe(2);
      // The backfill runs under FORCE row-level security, and the file can run again.
      await env!.admin.query(`SET app.current_tenant = ''`);
      expect(await runSqlFile(env!, UP, role)).toBeNull();
      expect(await runSqlFile(env!, UP, role)).toBeNull();
      expect(await dates()).toEqual(BACKFILLED);
      expect(await forced()).toBe(2);
    });
  });
});
