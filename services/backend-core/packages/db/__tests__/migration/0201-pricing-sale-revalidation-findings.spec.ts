/**
 * RTV-20 B5: `0201_pricing_sale_revalidation_findings` on a real PostgreSQL 16:
 * tenant isolation as the app role (empty GUC included), append-only triggers,
 * CHECK constraints, idempotent deduplication, and down refusal while rows exist
 * (also as a NOSUPERUSER owner under FORCE RLS), then down and up again.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asApp, asMigrationOwner, errorCode, runSqlFile } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0201_pricing_sale_revalidation_findings.sql";
const DOWN_PATH = resolve(DRIZZLE_DIR, "0201_pricing_sale_revalidation_findings.down.sql");
const TABLE = "pricing_sale_line_findings";

const id = (n: string): string => `02010000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const STORE_A = id("0a011");
const DEVICE_A = id("0a021");
const SALE_A = id("0a071");
const LINE_A = id("0a081");

let env: PgTestEnv | null = null;
let upSql = "";

const skip = (): boolean => env === null;

const insertFinding = (
  q: { query: (sql: string, values: unknown[]) => Promise<{ rowCount: number | null }> },
  kind = "price_mismatch",
  criticalRevision: number | null = null,
) =>
  q.query(
    `INSERT INTO ${TABLE}
       (tenant_id, store_id, sale_id, sale_line_id, device_id, sell_unit, kind,
        pricing_revision, critical_revision, sold_unit_price, priced_at, priced_at_upper, sale_received_at)
     VALUES ($1, $2, $3, $4, $5, 'each', $6, 1, $7, 50.0000, now(), now(), now())`,
    [TENANT_A, STORE_A, SALE_A, LINE_A, DEVICE_A, kind, criticalRevision],
  );

async function clearRows(): Promise<void> {
  await env!.admin.query(`BEGIN; SET LOCAL session_replication_role = replica; DELETE FROM ${TABLE}; COMMIT`);
}

async function exists(): Promise<boolean> {
  const r = await env!.admin.query<{ present: boolean }>(`SELECT to_regclass($1) IS NOT NULL AS present`, [TABLE]);
  return r.rows[0]!.present;
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err: unknown) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] !== "1") throw err;
    return;
  }
  upSql = readFileSync(resolve(DRIZZLE_DIR, UP_NAME), "utf8");
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  const a = env.admin;
  await a.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'psf-a', 'PSF A', 'EGP'), ($2, 'psf-b', 'PSF B', 'EGP')`,
    [TENANT_A, TENANT_B],
  );
  await a.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $2, 'A1', 'A1')`, [STORE_A, TENANT_A]);
  await a.query(`INSERT INTO devices (id, tenant_id, store_id, token_hash) VALUES ($1, $2, $3, '\\x01'::bytea)`, [
    DEVICE_A,
    TENANT_A,
    STORE_A,
  ]);
  await a.query(
    `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date,
       source_system, external_id, payload_hash, created_by, device_id)
     VALUES ($1, $2, $3, 'EGP', 50, now(), current_date, 'pos', 'ext-a', repeat('a', 64), $4, $5)`,
    [SALE_A, TENANT_A, STORE_A, id("0a0a1"), DEVICE_A],
  );
  await a.query(
    `INSERT INTO sale_lines (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount, unit)
     VALUES ($1, $2, $3, $4, 'L', 50, 'EGP', 1, 50, 'each')`,
    [LINE_A, SALE_A, TENANT_A, STORE_A],
  );
  await a.query(upSql);
  await a.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_test`);
}, 300_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
});

describe("0201_pricing_sale_revalidation_findings", () => {
  it("isolates tenants: own rows only, none with empty GUC, no cross-tenant insert", async () => {
    if (skip()) return;
    await insertFinding(env!.admin);
    try {
      const count = (tenant: string) =>
        asApp(env!, tenant, async (c) => (await c.query(`SELECT 1 FROM ${TABLE}`)).rowCount);
      expect([await count(TENANT_A), await count(TENANT_B), await count("")]).toEqual([1, 0, 0]);
      expect(await asApp(env!, TENANT_B, (c) => errorCode(() => insertFinding(c)))).toBe("42501");
    } finally {
      await clearRows();
    }
  });

  it("enforces append-only triggers and CHECK constraints", async () => {
    if (skip()) return;
    await insertFinding(env!.admin);
    try {
      // RLS has only SELECT/INSERT policies, so app-role UPDATE/DELETE see 0 rows and leave the row untouched.
      expect(await asApp(env!, TENANT_A, async (c) => (await c.query(`UPDATE ${TABLE} SET kind = 'device_clock_ahead'`)).rowCount)).toBe(0);
      expect(await asApp(env!, TENANT_A, async (c) => (await c.query(`DELETE FROM ${TABLE}`)).rowCount)).toBe(0);
      expect(await asApp(env!, TENANT_A, async (c) => (await c.query(`SELECT kind FROM ${TABLE}`)).rows)).toEqual([
        { kind: "price_mismatch" },
      ]);
      // Test the append-only triggers with a role that can reach the row.
      expect(await errorCode(() => env!.admin.query(`UPDATE ${TABLE} SET kind = 'device_clock_ahead'`))).toBe("42501");
      expect(await errorCode(() => env!.admin.query(`DELETE FROM ${TABLE}`))).toBe("42501");
      expect(await errorCode(() => env!.admin.query(`TRUNCATE ${TABLE}`))).toBe("42501");
      expect(await asApp(env!, TENANT_A, (c) => errorCode(() => insertFinding(c, "price_mismatch", null)))).toBe("23505");
      // Commit rev 2 first via admin so the rolled-back asApp duplicate check sees it.
      await insertFinding(env!.admin, "sold_before_correction", 2);
      expect(await asApp(env!, TENANT_A, (c) => errorCode(() => insertFinding(c, "sold_before_correction", 2)))).toBe("23505");
      expect(await asApp(env!, TENANT_A, (c) => errorCode(() => insertFinding(c, "sold_before_correction", 3)))).toBeNull();
      expect(await asApp(env!, TENANT_A, (c) => errorCode(() => insertFinding(c, "sold_before_correction", null)))).toBe("23514");
      expect(await asApp(env!, TENANT_A, (c) => errorCode(() => insertFinding(c, "device_clock_ahead", 2)))).toBe("23514");
      expect(await asApp(env!, TENANT_A, (c) => errorCode(() => insertFinding(c, "unknown_kind", null)))).toBe("23514");
    } finally {
      await clearRows();
    }
  });

  it("refuses a down while rows exist, also as a NOSUPERUSER owner", async () => {
    if (skip()) return;
    await insertFinding(env!.admin);
    try {
      expect(await runSqlFile(env!, DOWN_PATH)).toBe("P0001");
      const owner = {
        role: "rtv20_psf_owner",
        tables: [TABLE, "tenants"],
        functions: ["pricing_sale_line_findings_append_only()"],
      };
      await asMigrationOwner(env!, owner, async () => {
        const client = await env!.admin.connect();
        try {
          await client.query(`SET ROLE ${owner.role}`);
          expect(await errorCode(() => client.query(readFileSync(DOWN_PATH, "utf8")))).toBe("P0001");
        } finally {
          await client.query("ROLLBACK");
          await client.query("RESET ROLE");
          client.release();
        }
      });
      expect(await exists()).toBe(true);
    } finally {
      await clearRows();
    }
  });

  it("drops the table once empty, is rerunnable, and the up recreates it", async () => {
    if (skip()) return;
    expect(await runSqlFile(env!, DOWN_PATH)).toBeNull();
    expect(await runSqlFile(env!, DOWN_PATH)).toBeNull();
    expect(await exists()).toBe(false);
    await env!.admin.query(upSql);
    expect(await exists()).toBe(true);
  });
});
