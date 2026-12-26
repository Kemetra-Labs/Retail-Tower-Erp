/**
 * RTV-20 B5: `0198_sale_pricing_capture` on a real PostgreSQL 16, applied on top of a sale that already
 * exists: tenant isolation as the app role, the append-only triggers, and the down migration's refusal
 * while a row exists (also as a NOSUPERUSER owner under FORCE RLS), then down and up again.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asApp, asMigrationOwner, errorCode, runSqlFile } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0198_sale_pricing_capture.sql";
const DOWN_PATH = resolve(DRIZZLE_DIR, "0198_sale_pricing_capture.down.sql");
const TABLES = ["sale_line_pricing_capture", "sale_pricing_context"] as const;

const id = (n: string): string => `01980000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const STORE_A = id("0a011");
const DEVICE_A = id("0a021");
const SALE_A = id("0a071");
const LINE_A = id("0a081");

let env: PgTestEnv | null = null;
let upSql = "";

const skip = (): boolean => env === null;

const insertLine = (q: { query: (sql: string, values: unknown[]) => Promise<unknown> }) =>
  q.query(
    `INSERT INTO sale_line_pricing_capture
       (sale_line_id, sale_id, tenant_id, store_id, priced_at, priced_at_upper, time_basis_epoch, stale, clock_state)
     VALUES ($1, $2, $3, $4, now(), now(), 0, false, 'anchored')`,
    [LINE_A, SALE_A, TENANT_A, STORE_A],
  );
const insertContext = (q: { query: (sql: string, values: unknown[]) => Promise<unknown> }) =>
  q.query(
    `INSERT INTO sale_pricing_context (sale_id, tenant_id, store_id, stale, clock_state, offline_mode)
     VALUES ($1, $2, $3, false, 'anchored', 'allow_cached')`,
    [SALE_A, TENANT_A, STORE_A],
  );

/** Test cleanup only: the append-only triggers are off for this one transaction. */
async function clearRows(): Promise<void> {
  await env!.admin.query(
    `BEGIN; SET LOCAL session_replication_role = replica; DELETE FROM ${TABLES[0]}; DELETE FROM ${TABLES[1]}; COMMIT`,
  );
}

async function existing(): Promise<number> {
  const r = await env!.admin.query<{ n: number }>(
    `SELECT count(to_regclass(t))::int AS n FROM unnest($1::text[]) AS t`,
    [[...TABLES]],
  );
  return r.rows[0]!.n;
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
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'spc-a', 'SPC A', 'EGP'), ($2, 'spc-b', 'SPC B', 'EGP')`,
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
     VALUES ($1, $2, $3, $4, 'L', 50, 'EGP', 1, 50, 'pcs')`,
    [LINE_A, SALE_A, TENANT_A, STORE_A],
  );
  await a.query(upSql);
  await a.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_test`);
}, 300_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
});

describe("0198_sale_pricing_capture", () => {
  it("isolates tenants: own rows only, none with an empty setting, no cross-tenant insert", async () => {
    if (skip()) return;
    await insertLine(env!.admin);
    await insertContext(env!.admin);
    try {
      for (const table of TABLES) {
        const count = (tenant: string) =>
          asApp(env!, tenant, async (c) => (await c.query(`SELECT 1 FROM ${table}`)).rowCount);
        expect([await count(TENANT_A), await count(TENANT_B), await count("")]).toEqual([1, 0, 0]);
      }
      expect(await asApp(env!, TENANT_B, (c) => errorCode(() => insertLine(c)))).toBe("42501");
      expect(await asApp(env!, TENANT_B, (c) => errorCode(() => insertContext(c)))).toBe("42501");
    } finally {
      await clearRows();
    }
  });

  it.each(TABLES)("refuses a down while %s holds a row, also as a NOSUPERUSER owner", async (table) => {
    if (skip()) return;
    await (table === TABLES[0] ? insertLine(env!.admin) : insertContext(env!.admin));
    try {
      expect(await runSqlFile(env!, DOWN_PATH)).toBe("P0001");
      const owner = {
        role: `rtv20_spc_${table === TABLES[0] ? "line" : "sale"}`,
        tables: [...TABLES, "tenants"],
        functions: ["sale_pricing_capture_append_only()"],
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
      expect(await existing()).toBe(2);
    } finally {
      await clearRows();
    }
  });

  it("drops both tables once empty, is rerunnable, and the up recreates them", async () => {
    if (skip()) return;
    expect(await runSqlFile(env!, DOWN_PATH)).toBeNull();
    expect(await runSqlFile(env!, DOWN_PATH)).toBeNull();
    expect(await existing()).toBe(0);
    await env!.admin.query(upSql);
    expect(await existing()).toBe(2);
  });
});
