/**
 * `0161_sale_line_discount_approver_check` ([GATED: migration]; owner decision 2026-12-09, security audit,
 * "accept and flag"; no Jira issue) on a real PostgreSQL 16 (Testcontainers), applied on top of every earlier
 * migration.
 *
 * Proves:
 *   - BEFORE 0161: the column does not exist;
 *   - UP: a discounted line recorded before the migration keeps no verdict ("not recorded"); each of the five
 *     verdicts is stored on a discounted line and reads back; a line without a discount stores none; a verdict
 *     without a recorded discount and a value outside the vocabulary are refused by name; the CHECK is NOT VALID
 *     (no scan of the hot sale_lines table under the lock);
 *   - DOWN, as a NOSUPERUSER migration owner under FORCE RLS: refuses while any line carries a recorded verdict,
 *     in any tenant (the guard reads tenant by tenant under each one's GUC, never lifting FORCE), and once they
 *     are cleared it drops the column and its CHECK and keeps the 0134 discount facts; FORCE RLS stays on; the
 *     up re-applies cleanly.
 *
 * Fixtures are inserted on one superuser connection with `session_replication_role = replica` (foreign keys
 * and triggers off; CHECK constraints still apply), so no store, user or sale rows are needed; tenant rows are,
 * because the down guard lists the tenants.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { PoolClient } from "pg";

import { applyMigrationsBefore, asMigrationOwner, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP = "0161_sale_line_discount_approver_check.sql";
const DOWN = "0161_sale_line_discount_approver_check.down.sql";
const read = (name: string): string => readFileSync(resolve(DRIZZLE_DIR, name), "utf8");
const OWNER_ROLE = "rt0161_mig_owner";
const TENANT_A = "0a000000-0000-7000-8000-000000161011";
const TENANT_B = "0b000000-0000-7000-8000-000000161012";
const VERDICTS = ["verified", "approver_not_sent", "inactive_membership", "not_manager", "no_store_access"] as const;

let env: PgTestEnv | null = null;
const skip = (): boolean => env === null;
function pg(): PgTestEnv {
  if (!env) throw new Error("env not initialized");
  return env;
}

/** The constraint violated by `fn` (or the error code), or null when it succeeded. */
async function violated(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (err) {
    const e = err as { constraint?: string; code?: string };
    return e.constraint ?? e.code ?? "unknown";
  }
}

/** Run `fn` on one superuser connection with triggers and FKs off (fixtures only), committed. */
async function fixture<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pg().admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    const result = await fn(c);
    await c.query("COMMIT");
    return result;
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}

/**
 * A sale line (no parent sale: FKs are off). `discounted` adds a whole 0134 manual discount; `check` sets the
 * 0161 verdict (omitted: the pre-0161 shape).
 */
async function insertLine(opts: { discounted: boolean; check?: string | null; tenantId?: string }): Promise<string> {
  const id = randomUUID();
  const discount = opts.discounted
    ? `, discount_kind, discount_value, discount_amount, discount_reason_code, discount_authority_source,
         discount_approver_role`
    : "";
  const discountValues = opts.discounted ? `, 'percent', 10, 9, 'promotion', 'manager_session', 'manager'` : "";
  const check = opts.check === undefined ? "" : ", discount_approver_check";
  const checkValue = opts.check === undefined ? "" : ", $5";
  const params: unknown[] = [id, randomUUID(), opts.tenantId ?? TENANT_A, randomUUID()];
  if (opts.check !== undefined) params.push(opts.check);
  await fixture((c) =>
    c.query(
      `INSERT INTO sale_lines (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity,
                               line_amount, unit${discount}${check})
       VALUES ($1, $2, $3, $4, 'Widget', 45, 'EGP', 2, 81, 'ea'${discountValues}${checkValue})`,
      params,
    ),
  );
  return id;
}

async function columnCount(): Promise<number> {
  const r = await pg().admin.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'sale_lines' AND column_name = 'discount_approver_check'`,
  );
  return Number(r.rows[0]!.n);
}

async function discountColumnCount(): Promise<number> {
  const r = await pg().admin.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'sale_lines' AND column_name LIKE 'discount\\_%'`,
  );
  return Number(r.rows[0]!.n);
}

async function forcedRls(): Promise<boolean> {
  const r = await pg().admin.query<{ forced: boolean }>(
    `SELECT relforcerowsecurity AS forced FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relname = 'sale_lines'`,
  );
  return r.rows[0]!.forced;
}

/** Run a migration file as the NOSUPERUSER owner of the tables, tenant GUC pre-set to ''. */
async function runAsOwner(file: string): Promise<{ code: string | null; message: string }> {
  const owner = { role: OWNER_ROLE, tables: ["tenants", "sale_lines"], functions: [] };
  return asMigrationOwner(pg(), owner, async () => {
    const c = await pg().admin.connect();
    try {
      await c.query(`SET ROLE ${OWNER_ROLE}`);
      await c.query(`SELECT set_config('app.current_tenant', '', false)`);
      await c.query(read(file));
      return { code: null, message: "" };
    } catch (err) {
      const e = err as { code?: string; message?: string };
      return { code: e.code ?? "unknown", message: e.message ?? "" };
    } finally {
      await c.query("ROLLBACK").catch(() => undefined);
      await c.query("RESET ROLE").catch(() => undefined);
      await c.query("RESET app.current_tenant").catch(() => undefined);
      c.release();
    }
  });
}

/** Clear every recorded verdict (fixtures; triggers and FKs off). */
async function clearChecks(): Promise<void> {
  await fixture((c) => c.query(`UPDATE sale_lines SET discount_approver_check = NULL`));
}

let preExistingLine = "";

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) {
    // eslint-disable-next-line no-console
    console.warn(`\n[0161-sale-line-discount-approver-check.spec] Docker NOT AVAILABLE — skipping: ${started.skipReason}\n`);
    return;
  }
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP);
  await fixture((c) =>
    c.query(
      `INSERT INTO tenants (id, slug, name, default_currency_code)
       VALUES ($1, 'rt0161-a', 'RT0161 A', 'EGP'), ($2, 'rt0161-b', 'RT0161 B', 'EGP')`,
      [TENANT_A, TENANT_B],
    ),
  );
  preExistingLine = await insertLine({ discounted: true });
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

describe("0161 — before the migration", () => {
  it("has no discount_approver_check column", async () => {
    if (skip()) return;
    expect(await columnCount()).toBe(0);
  });
});

describe("0161 — up", () => {
  beforeAll(async () => {
    if (skip()) return;
    await pg().admin.query(read(UP));
  });

  it("adds the column", async () => {
    if (skip()) return;
    expect(await columnCount()).toBe(1);
  });

  it("keeps a discounted line recorded before the migration with no verdict (not recorded)", async () => {
    if (skip()) return;
    const r = await pg().admin.query(`SELECT discount_kind, discount_approver_check FROM sale_lines WHERE id = $1`, [
      preExistingLine,
    ]);
    expect(r.rows).toEqual([{ discount_kind: "percent", discount_approver_check: null }]);
  });

  it.each(VERDICTS)("stores %s on a discounted line and reads it back", async (verdict) => {
    if (skip()) return;
    const id = await insertLine({ discounted: true, check: verdict });
    const r = await pg().admin.query(`SELECT discount_approver_check FROM sale_lines WHERE id = $1`, [id]);
    expect(r.rows).toEqual([{ discount_approver_check: verdict }]);
  });

  it("stores a line without a discount and without a verdict", async () => {
    if (skip()) return;
    expect(await violated(() => insertLine({ discounted: false, check: null }))).toBeNull();
  });

  it.each([
    ["a verdict without a recorded discount", { discounted: false, check: "verified" }],
    ["an unknown verdict", { discounted: true, check: "approved" }],
    ["the shift-close-only reason approver_is_closer", { discounted: true, check: "approver_is_closer" }],
    ["a check_unavailable placeholder", { discounted: true, check: "check_unavailable" }],
  ])("refuses %s", async (_label, opts) => {
    if (skip()) return;
    expect(await violated(() => insertLine(opts))).toBe("sale_lines_discount_approver_check_allowed");
  });

  it("adds the CHECK NOT VALID", async () => {
    if (skip()) return;
    const r = await pg().admin.query<{ conname: string; validated: boolean }>(
      `SELECT conname, convalidated AS validated FROM pg_constraint
        WHERE conrelid = 'public.sale_lines'::regclass AND conname = 'sale_lines_discount_approver_check_allowed'`,
    );
    expect(r.rows).toEqual([{ conname: "sale_lines_discount_approver_check_allowed", validated: false }]);
  });
});

describe("0161 — down, as the NOSUPERUSER migration owner under FORCE RLS", () => {
  it("refuses while a verdict is recorded, and changes nothing", async () => {
    if (skip()) return;
    const refused = await runAsOwner(DOWN);
    expect(refused.code).toBe("P0001");
    expect(refused.message).toContain("0161 down refused");
    expect(await columnCount()).toBe(1);
    expect(await forcedRls()).toBe(true);
  });

  it("refuses with a single verdict recorded in one tenant only", async () => {
    if (skip()) return;
    await clearChecks();
    await insertLine({ discounted: true, check: "not_manager", tenantId: TENANT_B });
    const refused = await runAsOwner(DOWN);
    expect(refused.code).toBe("P0001");
    expect(refused.message).toContain("0161 down refused: 1 sale line(s)");
    expect(await columnCount()).toBe(1);
  });

  it("drops the column and its CHECK once the verdicts are cleared, keeps the 0134 facts, and the up re-applies", async () => {
    if (skip()) return;
    await clearChecks();
    expect((await runAsOwner(DOWN)).code).toBeNull();
    expect(await columnCount()).toBe(0);
    expect(await discountColumnCount()).toBe(7);
    const constraints = await pg().admin.query(
      `SELECT 1 FROM pg_constraint WHERE conname = 'sale_lines_discount_approver_check_allowed'`,
    );
    expect(constraints.rowCount).toBe(0);
    expect(await forcedRls()).toBe(true);
    expect((await runAsOwner(DOWN)).code).toBeNull();

    await pg().admin.query(read(UP));
    expect(await columnCount()).toBe(1);
    expect(await violated(() => insertLine({ discounted: true, check: "verified" }))).toBeNull();
  });
});
