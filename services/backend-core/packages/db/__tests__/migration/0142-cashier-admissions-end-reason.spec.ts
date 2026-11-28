/**
 * RT-1619 (decisions D1 to D5 of RT-1618): `0142_cashier_admissions_end_reason_authorization_revoked`
 * ([GATED: migration], owner approval: RT-1619 comment 19264) on a real PostgreSQL 16 (Testcontainers), applied on top
 * of every earlier migration.
 *
 * Proves:
 *   - BEFORE 0142: an admission ended with `authorization_revoked` is refused by `cashier_admissions_end_reason_valid`;
 *   - UP: it is accepted; the three older reasons and a live row (both NULL) still are; an unknown reason is still
 *     refused by the same CHECK; `cashier_admissions_ended_has_reason` (ended_at and end_reason both NULL or both set)
 *     is untouched; a second up is a no-op (re-runnable);
 *   - DOWN, as a NOSUPERUSER migration owner under FORCE RLS: refuses (P0001) while ANY admission, in any tenant,
 *     carries `authorization_revoked`. cashier_admissions has tenant-only policies (0035), so the guard lists the
 *     tenants as platform admin with the nil tenant pinned, then reads each tenant's rows under that tenant's GUC
 *     (the 0134 pattern), transaction-local, and never lifts FORCE; once none does, it restores the three-reason CHECK, which then refuses the new reason again;
 *     the up re-applies cleanly.
 *
 * Fixtures are inserted on one superuser connection with `session_replication_role = replica` (foreign keys and
 * triggers off; CHECK constraints still apply), so no tenant, store, user or device rows are needed.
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
const UP = "0142_cashier_admissions_end_reason_authorization_revoked.sql";
const DOWN = "0142_cashier_admissions_end_reason_authorization_revoked.down.sql";
const sql = (name: string): string => readFileSync(resolve(DRIZZLE_DIR, name), "utf8");
const OWNER_ROLE = "rt1619_mig_owner";
const TENANT_A = "0a000000-0000-7000-8000-000000161911";
const TENANT_B = "0b000000-0000-7000-8000-000000161912";
const CHECK = "cashier_admissions_end_reason_valid";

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

/** An admission (no parent rows: FKs are off). `reason` null = a live row. */
async function insertAdmission(reason: string | null, tenantId: string = TENANT_A): Promise<string> {
  const id = randomUUID();
  const ended = reason === null ? null : new Date(Date.now() - 60_000);
  await fixture((c) =>
    c.query(
      `INSERT INTO cashier_admissions
         (id, tenant_id, store_id, user_id, device_id, mode, created_at, renewed_at, expires_at, ended_at, end_reason)
       VALUES ($1, $2, $3, $4, $5, 'online', now() - interval '1 hour', now() - interval '1 hour',
               now() + interval '11 hours', $6, $7)`,
      [id, tenantId, randomUUID(), randomUUID(), randomUUID(), ended, reason],
    ),
  );
  return id;
}

async function checkAdmitsNewReason(): Promise<boolean> {
  const r = await pg().admin.query<{ def: string }>(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`,
    [CHECK],
  );
  return r.rows.length === 1 && r.rows[0]!.def.includes("authorization_revoked");
}

/** Run a migration file as the NOSUPERUSER owner of cashier_admissions, tenant GUC pre-set to ''. */
async function runAsOwner(file: string): Promise<{ code: string | null; message: string }> {
  const owner = { role: OWNER_ROLE, tables: ["tenants", "cashier_admissions"], functions: [] };
  return asMigrationOwner(pg(), owner, async () => {
    const c = await pg().admin.connect();
    try {
      await c.query(`SET ROLE ${OWNER_ROLE}`);
      await c.query(`SELECT set_config('app.current_tenant', '', false)`);
      await c.query(sql(file));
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

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) {
    // eslint-disable-next-line no-console
    console.warn(`\n[0142-cashier-admissions-end-reason.spec] Docker NOT AVAILABLE - skipping: ${started.skipReason}\n`);
    return;
  }
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP);
  // The down guard lists the tenants, so the fixtures' tenants must exist (the admissions' other FKs stay off).
  await fixture((c) =>
    c.query(
      `INSERT INTO tenants (id, slug, name, default_currency_code)
       VALUES ($1, 'rt1619-a', 'RT1619 A', 'EGP'), ($2, 'rt1619-b', 'RT1619 B', 'EGP')`,
      [TENANT_A, TENANT_B],
    ),
  );
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

describe("0142 - before the migration", () => {
  it("refuses `authorization_revoked` by the end-reason CHECK", async () => {
    if (skip()) return;
    expect(await checkAdmitsNewReason()).toBe(false);
    expect(await violated(() => insertAdmission("authorization_revoked"))).toBe(CHECK);
  });
});

describe("0142 - up", () => {
  beforeAll(async () => {
    if (skip()) return;
    await pg().admin.query(sql(UP));
  });

  it("admits `authorization_revoked` and keeps the older reasons and a live row", async () => {
    if (skip()) return;
    expect(await checkAdmitsNewReason()).toBe(true);
    for (const reason of ["authorization_revoked", "device_end", "takeover", "expired", null]) {
      expect(await violated(() => insertAdmission(reason))).toBeNull();
    }
  });

  it("still refuses an unknown reason, by the same CHECK", async () => {
    if (skip()) return;
    expect(await violated(() => insertAdmission("membership_revoked"))).toBe(CHECK);
    expect(await violated(() => insertAdmission(""))).toBe(CHECK);
  });

  it("leaves `cashier_admissions_ended_has_reason` untouched: an ended row needs a reason and a live row has none", async () => {
    if (skip()) return;
    const noReason = await violated(() =>
      fixture((c) =>
        c.query(
          `INSERT INTO cashier_admissions
             (id, tenant_id, store_id, user_id, device_id, mode, created_at, renewed_at, expires_at, ended_at)
           VALUES ($1, $2, $3, $4, $5, 'online', now() - interval '1 hour', now() - interval '1 hour',
                   now() + interval '11 hours', now())`,
          [randomUUID(), TENANT_A, randomUUID(), randomUUID(), randomUUID()],
        ),
      ),
    );
    expect(noReason).toBe("cashier_admissions_ended_has_reason");
  });

  it("adds the CHECK NOT VALID and validates it in its own transaction: it ends up validated", async () => {
    if (skip()) return;
    expect(sql(UP)).toMatch(/NOT VALID;[\s\S]*COMMIT;[\s\S]*BEGIN;[\s\S]*VALIDATE CONSTRAINT cashier_admissions_end_reason_valid/);
    const r = await pg().admin.query<{ v: boolean }>(`SELECT convalidated AS v FROM pg_constraint WHERE conname = $1`, [CHECK]);
    expect(r.rows[0]!.v).toBe(true);
  });

  it("is re-runnable: a second up is a no-op", async () => {
    if (skip()) return;
    await pg().admin.query(sql(UP));
    expect(await checkAdmitsNewReason()).toBe(true);
  });
});

describe("0142 - down", () => {
  it("refuses (P0001) while an admission in ANY tenant carries `authorization_revoked`", async () => {
    if (skip()) return;
    await insertAdmission("authorization_revoked", TENANT_B);
    const result = await runAsOwner(DOWN);
    expect(result.code).toBe("P0001");
    expect(result.message).toContain("0142 down refused");
    expect(await checkAdmitsNewReason()).toBe(true);
  });

  it("restores the three-reason CHECK once none carries it, and the up re-applies cleanly", async () => {
    if (skip()) return;
    await fixture((c) =>
      c.query(`UPDATE cashier_admissions SET end_reason = 'device_end' WHERE end_reason = 'authorization_revoked'`),
    );
    const result = await runAsOwner(DOWN);
    expect(result.code).toBeNull();
    // The owner run is rolled back by the helper, so apply the down for real as the superuser to assert its effect.
    await pg().admin.query(sql(DOWN));
    expect(await checkAdmitsNewReason()).toBe(false);
    expect(await violated(() => insertAdmission("authorization_revoked"))).toBe(CHECK);
    expect(await violated(() => insertAdmission("device_end"))).toBeNull();
    await pg().admin.query(sql(UP));
    expect(await checkAdmitsNewReason()).toBe(true);
  });
});
