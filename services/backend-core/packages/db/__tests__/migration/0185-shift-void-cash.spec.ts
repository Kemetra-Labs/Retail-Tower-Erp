/**
 * 0185 — the cash of voided sales in a shift's close (Jira RTV-101; [GATED];
 * contract pos-shifts.openapi.yaml 1.8.0-draft).
 *
 * Applies every migration before 0185 against a real Postgres, seeds a recorded
 * close, then applies 0185 AS A NON-SUPERUSER OWNER (FORCE RLS applies to it,
 * as in production) and proves:
 *   - an earlier close reads "does not say" (`void_cash_reported` false);
 *   - each table has FORCED RLS with SELECT + INSERT only, is append-only for
 *     every role (42501), and pins its rows to the close's tenant and store;
 *   - a void is claimed once; the line CHECKs keep the two kinds apart;
 *   - down refuses while a close reported its void cash, as that same owner,
 *     and otherwise round-trips with up.
 */
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";

import type { PoolClient } from "pg";

import {
  applyMigrationsBefore,
  asApp,
  asMigrationOwner,
  errorCode,
  inRolledBackTx,
  runSqlFile,
  startPgEnvOrSkip,
  type MigrationOwner,
} from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0185_shift_void_cash.sql";
const UP = resolve(DRIZZLE_DIR, UP_NAME);
const DOWN = resolve(DRIZZLE_DIR, "0185_shift_void_cash.down.sql");
const TABLES = ["shift_void_claims", "shift_void_lines"] as const;

const id = (tail: string): string => `0a000000-0000-7000-8000-000000101${tail}`;
const TENANT_A = id("001");
const TENANT_B = id("002");
const STORE_A = id("011");
const STORE_A2 = id("012");
const DEVICE = id("021");
const CASHIER = id("031");
const SALE = id("041");
const VOID = id("051");
const HASH = createHash("sha256").update("rtv101").digest();

const OWNER: MigrationOwner = {
  role: "rtv101_migration_owner",
  tables: ["tenants", "stores", "shift_closes", "sale_voids", ...TABLES],
  functions: ["shift_cash_up_append_only()"],
};

let env: PgTestEnv | null = null;
let earlierClose = "";
const pg = (): PgTestEnv => {
  if (!env) throw new Error("env not initialized");
  return env;
};
const skip = (): boolean => env === null;

/** A closed cash-up shift of store A; returns its id. `reported` only exists after the migration. */
async function seedClose(client: { query: PoolClient["query"] }, reported?: boolean): Promise<string> {
  const shiftId = randomUUID();
  await client.query(
    `INSERT INTO shifts (shift_id, tenant_id, store_id, opening_cashier_user_id, opening_device_id, opened_at,
                         source, currency_code, opening_float, business_date, received_at, recorded_by_user_id,
                         payload_hash)
     VALUES ($1, $2, $3, $4, $5, now() - interval '1 hour', 'cash_up', 'EGP', 500, current_date, now(), $4, $6)`,
    [shiftId, TENANT_A, STORE_A, CASHIER, DEVICE, HASH],
  );
  await client.query(
    `INSERT INTO shift_closes
       (shift_id, tenant_id, store_id, device_id, closed_at, close_kind, currency_code,
        opening_float, cash_sales_total, cash_refunds_total, pay_in_total, pay_out_total, expected_cash,
        counted_cash, variance, sale_count, closing_user_id, recorded_by_user_id, payload_hash
        ${reported === undefined ? "" : ", void_cash_reported"})
     VALUES ($1, $2, $3, $4, now(), 'normal', 'EGP', 500, 100, 50, 0, 0, 550, 550, 0, 1, $5, $5, $6
        ${reported === undefined ? "" : `, ${String(reported)}`})`,
    [shiftId, TENANT_A, STORE_A, DEVICE, CASHIER, HASH],
  );
  await client.query(`UPDATE shifts SET lifecycle_state = 'closed' WHERE shift_id = $1`, [shiftId]);
  return shiftId;
}

const PAYOUT = {
  position: 0,
  tenant_id: TENANT_A,
  store_id: STORE_A,
  kind: "payout",
  amount: "50.00",
  void_ref: VOID,
  outcome: "claimed",
};
const EXCEPTION = {
  position: 0,
  tenant_id: TENANT_A,
  store_id: STORE_A,
  kind: "exception",
  amount: "50.00",
  sale_external_id: "2026-10-05-0007",
  reason: "void_refused",
  paid_at: "2026-10-05T12:00:00Z",
  approval_id: VOID,
  approved_by_user_id: CASHIER,
  requested_by_user_id: CASHIER,
};

function insertLine(client: { query: PoolClient["query"] }, line: Record<string, unknown>): Promise<unknown> {
  const row = { shift_id: earlierClose, ...line };
  const keys = Object.keys(row);
  return client.query(
    `INSERT INTO shift_void_lines (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(row),
  );
}

const insertClaim = (client: { query: PoolClient["query"] }, over: Record<string, string> = {}): Promise<unknown> => {
  const row = { void_id: VOID, shift_id: earlierClose, tenant_id: TENANT_A, store_id: STORE_A, ...over };
  return client.query(
    `INSERT INTO shift_void_claims (void_id, shift_id, tenant_id, store_id) VALUES ($1, $2, $3, $4)`,
    [row.void_id, row.shift_id, row.tenant_id, row.store_id],
  );
};

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) {
    // eslint-disable-next-line no-console
    console.warn(`\n[0185 spec] Docker NOT AVAILABLE — skipping: ${started.skipReason}\n`);
    return;
  }
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  const a = env.admin;
  await a.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'rtv101-a', 'A'), ($2, 'rtv101-b', 'B')`, [
    TENANT_A,
    TENANT_B,
  ]);
  await a.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $3, 'A1', 'A1'), ($2, $3, 'A2', 'A2')`, [
    STORE_A,
    STORE_A2,
    TENANT_A,
  ]);
  await a.query(`INSERT INTO users (id, email) VALUES ($1, 'c@rtv101.example')`, [CASHIER]);
  await a.query(`INSERT INTO devices (id, tenant_id, store_id, label, token_hash) VALUES ($1, $2, $3, 'till', $4)`, [
    DEVICE,
    TENANT_A,
    STORE_A,
    HASH,
  ]);
  await a.query(
    `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date,
                        source_system, external_id, payload_hash, created_by)
     VALUES ($1, $2, $3, 'EGP', 50, now(), current_date, 'pos-pulse', 'rtv101-sale', $4, $5)`,
    [SALE, TENANT_A, STORE_A, "b".repeat(64), CASHIER],
  );
  await a.query(
    `INSERT INTO sale_voids (id, sale_id, tenant_id, store_id, business_date, source_system, external_id,
                             payload_hash, created_by)
     VALUES ($1, $2, $3, $4, current_date, 'pos-pulse', 'rtv101-void', $5, $6)`,
    [VOID, SALE, TENANT_A, STORE_A, "a".repeat(64), CASHIER],
  );
  earlierClose = await seedClose(a);
  expect(await asMigrationOwner(env, OWNER, () => runSqlFile(pg(), UP, OWNER.role))).toBeNull();
  await ensureAppRole(env);
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

describe("0185 up (as a non-superuser owner)", () => {
  it("leaves an earlier close, and a writer that does not know the column, at 'does not say'", async () => {
    if (skip()) return;
    const reported = await inRolledBackTx(pg().admin, async (c) => {
      const older = await seedClose(c);
      return (
        await c.query<{ r: boolean }>(
          `SELECT void_cash_reported AS r FROM shift_closes WHERE shift_id = ANY($1::uuid[])`,
          [[earlierClose, older]],
        )
      ).rows.map((row) => row.r);
    });
    expect(reported).toEqual([false, false]);
  });

  it.each(TABLES)("%s has FORCED RLS and SELECT + INSERT policies only", async (table) => {
    if (skip()) return;
    const rls = await pg().admin.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, [
      table,
    ]);
    expect(rls.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    const policies = await pg().admin.query<{ cmd: string }>(
      `SELECT cmd FROM pg_policies WHERE tablename = $1 ORDER BY cmd`,
      [table],
    );
    expect(policies.rows.map((row) => row.cmd)).toEqual(["INSERT", "SELECT"]);
  });
});

describe("tenancy and append-only", () => {
  const inserts = [
    ["shift_void_claims", (c: PoolClient) => insertClaim(c)],
    ["shift_void_lines", (c: PoolClient) => insertLine(c, PAYOUT)],
  ] as const;

  it.each(inserts)("%s: another tenant, no tenant and an empty tenant neither write nor read", async (table, insert) => {
    if (skip()) return;
    for (const guc of [TENANT_B, null, ""]) {
      expect(await asApp(pg(), guc, (c) => errorCode(() => insert(c)))).toBe("42501");
    }
    const seen = await asApp(pg(), TENANT_A, async (c) => {
      await insert(c);
      const own = (await c.query(`SELECT 1 FROM ${table}`)).rowCount;
      await c.query("SELECT set_config('app.current_tenant', $1, true)", [TENANT_B]);
      return [own, (await c.query(`SELECT 1 FROM ${table}`)).rowCount];
    });
    expect(seen).toEqual([1, 0]);
  });

  it.each(inserts)("%s: no role changes, deletes or truncates a row (42501)", async (table, insert) => {
    if (skip()) return;
    for (const sql of [`UPDATE ${table} SET store_id = store_id`, `DELETE FROM ${table}`, `TRUNCATE ${table}`]) {
      const code = await inRolledBackTx(pg().admin, async (c) => {
        await insert(c);
        return errorCode(() => c.query(sql));
      });
      expect(code).toBe("42501");
    }
  });
});

describe("shift_void_claims", () => {
  it.each<[string, Record<string, string>, string | null]>([
    ["a void of the close's store", {}, null],
    ["another store than the close's", { store_id: STORE_A2 }, "23503"],
    ["a void that does not exist", { void_id: SALE }, "23503"],
  ])("%s → %s", async (_label, over, code) => {
    if (skip()) return;
    expect(await asApp(pg(), TENANT_A, (c) => errorCode(() => insertClaim(c, over)))).toBe(code);
  });

  it("one shift only claims a void (23505)", async () => {
    if (skip()) return;
    const code = await inRolledBackTx(pg().admin, async (c) => {
      await insertClaim(c);
      const other = await seedClose(c, true);
      return errorCode(() => insertClaim(c, { shift_id: other }));
    });
    expect(code).toBe("23505");
  });
});

describe("shift_void_lines — CHECKs", () => {
  it.each<[string, Record<string, unknown>, string | null]>([
    ["a payout", PAYOUT, null],
    ["an unresolved payout of a void nobody knows", { ...PAYOUT, void_ref: SALE, outcome: "unresolved" }, null],
    ["an exception", EXCEPTION, null],
    ["an exception naming a user nobody knows", { ...EXCEPTION, approved_by_user_id: SALE }, null],
    ["another store than the close's", { ...PAYOUT, store_id: STORE_A2 }, "23503"],
    ["a payout without its outcome", { ...PAYOUT, outcome: null }, "23514"],
    ["a payout with an approval", { ...PAYOUT, approval_id: VOID }, "23514"],
    ["an exception without its approver", { ...EXCEPTION, approved_by_user_id: null }, "23514"],
    ["an exception with a void", { ...EXCEPTION, void_ref: VOID }, "23514"],
    ["a zero amount", { ...PAYOUT, amount: "0" }, "23514"],
    ["an amount of NaN", { ...PAYOUT, amount: "NaN" }, "23514"],
    ["an unknown kind", { ...PAYOUT, kind: "other" }, "23514"],
    ["an unknown outcome", { ...PAYOUT, outcome: "other" }, "23514"],
    ["an unknown reason", { ...EXCEPTION, reason: "other" }, "23514"],
    ["an empty sale id", { ...EXCEPTION, sale_external_id: "" }, "23514"],
    ["a 65-character sale id", { ...EXCEPTION, sale_external_id: "x".repeat(65) }, "23514"],
    ["a negative position", { ...PAYOUT, position: -1 }, "23514"],
  ])("%s → %s", async (_label, line, code) => {
    if (skip()) return;
    expect(await asApp(pg(), TENANT_A, (c) => errorCode(() => insertLine(c, line)))).toBe(code);
  });
});

describe("0185 down (as the same owner)", () => {
  it("round-trips while no close reported void cash, and refuses (55000) once one did", async () => {
    if (skip()) return;
    const run = (file: string): Promise<string | null> =>
      asMigrationOwner(pg(), OWNER, () => runSqlFile(pg(), file, OWNER.role));
    const present = async (): Promise<unknown[]> =>
      (await pg().admin.query(`SELECT to_regclass('shift_void_claims') AS c, to_regclass('shift_void_lines') AS l`)).rows;

    expect(await run(DOWN)).toBeNull();
    expect(await present()).toEqual([{ c: null, l: null }]);
    expect(await run(UP)).toBeNull();

    await seedClose(pg().admin, true);
    expect(await run(DOWN)).toBe("55000");
    expect(await present()).toEqual([{ c: "shift_void_claims", l: "shift_void_lines" }]);
  }, 60_000);
});
