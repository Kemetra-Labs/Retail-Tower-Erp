/**
 * RT-1700: `0160_ai_operator_sessions_mint_key` migration test (RT-1645 slice d).
 *
 * Validates `packages/db/drizzle/0160_ai_operator_sessions_mint_key.sql` (+ `.down.sql`) on a real PostgreSQL,
 * applied on top of every earlier migration with an `ai_operator_sessions` row already present (the UPGRADE path):
 *   - no backfill: an existing session keeps a NULL `mint_key_hash`;
 *   - the CHECK stores only a 32-byte digest (or NULL), and the partial lookup index exists;
 *   - the app role can write and read the column under the 0152 RLS policies, own tenant only;
 *   - the down drops only the column, its CHECK and its index, keeps every row, and can run again; the up re-applies.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asApp, errorCode } from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0160_ai_operator_sessions_mint_key.sql";
const UP_PATH = resolve(DRIZZLE_DIR, UP_NAME);
const DOWN_PATH = resolve(DRIZZLE_DIR, "0160_ai_operator_sessions_mint_key.down.sql");

const id = (n: string): string => `17000000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const STORE_A = id("0a101");
const CASHIER = id("0c001");
const DEVICE_A = id("0d0a1");
const ADMISSION_A = id("0e0a1");
const EXISTING = id("0f001");
const NEW_SESSION = id("0f002");

const T = "ai_operator_sessions";
const COLUMN = "mint_key_hash";
const CHECK = "ai_operator_sessions_mint_key_hash_len";
const INDEX = "idx_ai_operator_sessions_mint_key";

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
  const a = pgEnv.admin;
  await a.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES
       ($1, 'aimk-a', 'AI Mint A', 'USD'), ($2, 'aimk-b', 'AI Mint B', 'USD')`,
    [TENANT_A, TENANT_B],
  );
  await a.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $2, 'a1', 'A1')`, [STORE_A, TENANT_A]);
  await a.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'aimk-cashier@fixture.invalid', NULL)`, [CASHIER]);
  await a.query(
    `INSERT INTO devices (id, tenant_id, store_id, token_hash) VALUES ($1, $2, $3, decode(md5('rt1700-a'), 'hex'))`,
    [DEVICE_A, TENANT_A, STORE_A],
  );
  await a.query(
    `INSERT INTO cashier_admissions (id, tenant_id, store_id, user_id, device_id, mode, expires_at)
     VALUES ($1, $2, $3, $4, $5, 'online', now() + interval '12 hours')`,
    [ADMISSION_A, TENANT_A, STORE_A, CASHIER, DEVICE_A],
  );
  await a.query(
    `INSERT INTO ${T} (id, tenant_id, store_id, device_id, user_id, admission_id, token_hash, created_at, expires_at,
                       ended_at, end_reason)
     VALUES ($1, $2, $3, $4, $5, $6, decode(repeat('ab', 32), 'hex'), now() - interval '10 minutes',
             now() - interval '6 minutes', now() - interval '6 minutes', 'expired')`,
    [EXISTING, TENANT_A, STORE_A, DEVICE_A, CASHIER, ADMISSION_A],
  );
}

function insertWithKey(keyHex: string | null): Promise<unknown> {
  return guard().admin.query(
    `INSERT INTO ${T} (id, tenant_id, store_id, device_id, user_id, admission_id, token_hash, mint_key_hash,
                       created_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, decode(repeat('cd', 32), 'hex'), decode($7, 'hex'), now(), now() + interval '5 minutes')`,
    [NEW_SESSION, TENANT_A, STORE_A, DEVICE_A, CASHIER, ADMISSION_A, keyHex],
  );
}

async function columnCount(): Promise<number> {
  const r = await guard().admin.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`,
    [T, COLUMN],
  );
  return r.rows[0]!.n;
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err: unknown) {
    dockerSkipReason = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      // eslint-disable-next-line no-console
      console.warn(`\n[0160-ai-operator-sessions-mint-key.spec] Docker NOT AVAILABLE, skipping. Reason: ${dockerSkipReason}\n`);
      return;
    }
    throw new Error(`Container start failed: ${dockerSkipReason}`);
  }
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await seedBefore(env);
  upSql = readFileSync(UP_PATH, "utf8");
  downSql = readFileSync(DOWN_PATH, "utf8");
  await env.admin.query(upSql);
  await ensureAppRole(env);
}, 180_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  if (skip() || !env) return;
  await env.admin.query(`DELETE FROM ${T} WHERE id = $1`, [NEW_SESSION]);
});

describe("0160: files exist", () => {
  it("up + down migration files are present", () => {
    expect(existsSync(UP_PATH)).toBe(true);
    expect(existsSync(DOWN_PATH)).toBe(true);
  });
});

describe("0160: column, CHECK and index", () => {
  it("adds a nullable bytea column and backfills nothing", async () => {
    if (skip()) return;
    const a = guard().admin;
    const col = await a.query(
      `SELECT data_type, is_nullable FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`,
      [T, COLUMN],
    );
    expect(col.rows[0]).toEqual({ data_type: "bytea", is_nullable: "YES" });
    const existing = await a.query(`SELECT ${COLUMN} FROM ${T} WHERE id = $1`, [EXISTING]);
    expect(existing.rows[0]).toEqual({ [COLUMN]: null });
  });

  it("stores only a 32-byte digest or NULL (23514)", async () => {
    if (skip()) return;
    expect(await errorCode(() => insertWithKey("ef".repeat(31)))).toBe("23514");
    expect(await errorCode(() => insertWithKey("ef".repeat(33)))).toBe("23514");
    expect(await errorCode(() => insertWithKey("ef".repeat(32)))).toBeNull();
  });

  it("has the partial (tenant, device, key) lookup index", async () => {
    if (skip()) return;
    const r = await guard().admin.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE tablename = $1 AND indexname = $2`,
      [T, INDEX],
    );
    expect(r.rows[0]?.indexdef).toMatch(/\(tenant_id, device_id, mint_key_hash\) WHERE \(mint_key_hash IS NOT NULL\)/);
  });
});

describe("0160: the app role under the 0152 RLS policies", () => {
  it("reads the key in its own tenant only", async () => {
    if (skip()) return;
    await insertWithKey("ef".repeat(32));
    const own = await asApp(guard(), TENANT_A, (c) =>
      c.query(`SELECT count(*)::int AS n FROM ${T} WHERE ${COLUMN} = decode($1, 'hex')`, ["ef".repeat(32)]),
    );
    expect(own.rows[0]).toEqual({ n: 1 });
    const other = await asApp(guard(), TENANT_B, (c) =>
      c.query(`SELECT count(*)::int AS n FROM ${T} WHERE ${COLUMN} = decode($1, 'hex')`, ["ef".repeat(32)]),
    );
    expect(other.rows[0]).toEqual({ n: 0 });
  });
});

describe("0160: down and up again", () => {
  it("the down drops only the column, CHECK and index, and keeps every row; the up re-applies", async () => {
    if (skip()) return;
    const a = guard().admin;
    await insertWithKey("ef".repeat(32));
    await a.query(downSql);
    expect(await columnCount()).toBe(0);
    const left = await a.query<{ n: number }>(
      `SELECT (SELECT count(*)::int FROM pg_constraint WHERE conname = $1)
            + (SELECT count(*)::int FROM pg_indexes WHERE indexname = $2) AS n`,
      [CHECK, INDEX],
    );
    expect(left.rows[0]).toEqual({ n: 0 });
    const rows = await a.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${T}`);
    expect(rows.rows[0]).toEqual({ n: 2 });
    expect(await errorCode(() => a.query(upSql))).toBeNull();
    expect(await columnCount()).toBe(1);
    await ensureAppRole(guard());
  });

  it("the down can be run again once the column is gone", async () => {
    if (skip()) return;
    const a = guard().admin;
    await a.query(downSql);
    expect(await errorCode(() => a.query(downSql))).toBeNull();
    expect(await errorCode(() => a.query(upSql))).toBeNull();
    await ensureAppRole(guard());
  });
});
