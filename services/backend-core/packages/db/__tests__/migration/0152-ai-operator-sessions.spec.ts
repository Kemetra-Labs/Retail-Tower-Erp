/**
 * RT-1699: `0152_ai_operator_sessions` migration test (RT-1645 slice b, Confluence 104988673 §5 option B).
 *
 * Validates `packages/db/drizzle/0152_ai_operator_sessions.sql` (+ `.down.sql`) on a real PostgreSQL
 * (Testcontainers), applied on top of every earlier migration with tenants, stores, users, devices and cashier
 * admissions already present (the UPGRADE path):
 *   - no backfill: the table is empty after the migration;
 *   - FORCE RLS and the exact policy set (SELECT, INSERT, UPDATE; no DELETE);
 *   - the CHECKs (32-byte token hash, the one audience, a lifetime of at most 900 s, the closed end_reason set,
 *     ended_at and end_reason set together), the UNIQUE token hash, one live session per admission, and the
 *     same-tenant store and admission foreign keys;
 *   - RLS as the NOBYPASSRLS app role: own tenant only; an unset or empty GUC sees nothing (no 22P02); no insert or
 *     update across tenants; no delete;
 *   - the down drops only this table, the up re-applies cleanly, and the down can run again.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { PoolClient } from "pg";

import { applyMigrationsBefore, asApp, asMigrationOwner, errorCode } from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0152_ai_operator_sessions.sql";
const UP_PATH = resolve(DRIZZLE_DIR, UP_NAME);
const DOWN_PATH = resolve(DRIZZLE_DIR, "0152_ai_operator_sessions.down.sql");

const id = (n: string): string => `16990000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const STORE_A = id("0a101");
const STORE_B = id("0b101");
const CASHIER = id("0c001");
const DEVICE_A = id("0d0a1");
const DEVICE_B = id("0d0b1");
const ADMISSION_A = id("0e0a1");
const ADMISSION_A2 = id("0e0a2");
const ADMISSION_B = id("0e0b1");

const T = "ai_operator_sessions";
const INSERT = `INSERT INTO ${T}
  (id, tenant_id, store_id, device_id, user_id, admission_id, token_hash, audience, created_at, expires_at,
   ended_at, end_reason)
  VALUES ($1, $2, $3, $4, $5, $6, decode($7, 'hex'), $8, '2026-12-03T10:00:00Z', $9, $10, $11)`;

interface Session {
  tenant: string;
  store: string;
  device: string;
  admission: string;
  tokenHex?: string;
  audience?: string;
  expiresAt?: string;
  endedAt?: string | null;
  endReason?: string | null;
}

let seq = 0;
function params(s: Session): unknown[] {
  seq += 1;
  const n = String(seq).padStart(4, "0");
  return [
    `16990000-0000-7000-8000-00000001${n}`,
    s.tenant,
    s.store,
    s.device,
    CASHIER,
    s.admission,
    s.tokenHex ?? n.repeat(16),
    s.audience ?? "rt.pos.cashier_ai",
    s.expiresAt ?? "2026-12-03T10:05:00Z",
    s.endedAt ?? null,
    s.endReason ?? null,
  ];
}

const A: Session = { tenant: TENANT_A, store: STORE_A, device: DEVICE_A, admission: ADMISSION_A };
const B: Session = { tenant: TENANT_B, store: STORE_B, device: DEVICE_B, admission: ADMISSION_B };
const ENDED = { endedAt: "2026-12-03T10:01:00Z", endReason: "client_end" };

let env: PgTestEnv | null = null;
let dockerSkipReason: string | null = null;
let upSql = "";
let downSql = "";
let rowsAfterUp = "";

const skip = (): boolean => dockerSkipReason !== null && process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1";

function guard(): PgTestEnv {
  if (!env) throw new Error(`Docker unavailable: ${dockerSkipReason}`);
  return env;
}

/** Tenant A holds one live admission and one ended one (one live admission per tenant, store and user). */
async function seedBefore(pgEnv: PgTestEnv): Promise<void> {
  await pgEnv.admin.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES
       ($1, 'aiop-a', 'AI Op A', 'USD'), ($2, 'aiop-b', 'AI Op B', 'USD')`,
    [TENANT_A, TENANT_B],
  );
  await pgEnv.admin.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $3, 'a1', 'A1'), ($2, $4, 'b1', 'B1')`, [
    STORE_A,
    STORE_B,
    TENANT_A,
    TENANT_B,
  ]);
  await pgEnv.admin.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'aiop-cashier@fixture.invalid', NULL)`, [
    CASHIER,
  ]);
  await pgEnv.admin.query(
    `INSERT INTO devices (id, tenant_id, store_id, token_hash) VALUES
       ($1, $3, $4, decode(md5('rt1699-a'), 'hex')), ($2, $5, $6, decode(md5('rt1699-b'), 'hex'))`,
    [DEVICE_A, DEVICE_B, TENANT_A, STORE_A, TENANT_B, STORE_B],
  );
  await pgEnv.admin.query(
    `INSERT INTO cashier_admissions (id, tenant_id, store_id, user_id, device_id, mode, expires_at, ended_at, end_reason)
     VALUES
       ($1, $4, $5, $7, $8, 'online', now() + interval '12 hours', NULL, NULL),
       ($2, $4, $5, $7, $8, 'online', now() + interval '12 hours', now(), 'device_end'),
       ($3, $6, $9, $7, $10, 'online', now() + interval '12 hours', NULL, NULL)`,
    [ADMISSION_A, ADMISSION_A2, ADMISSION_B, TENANT_A, STORE_A, TENANT_B, CASHIER, DEVICE_A, STORE_B, DEVICE_B],
  );
}

/** A session written as the superuser (fixtures). */
function insertRow(pgEnv: PgTestEnv, s: Session): Promise<unknown> {
  return pgEnv.admin.query(INSERT, params(s));
}

function asTenant<T2>(tenant: string | null, work: (c: PoolClient) => Promise<T2>): Promise<T2> {
  return asApp(guard(), tenant, work);
}

async function expectCode(work: Promise<unknown>, code: string): Promise<void> {
  await expect(work).rejects.toMatchObject({ code });
}

beforeAll(async () => {
  // Only a container start may be skipped; a migration or fixture failure below fails the suite.
  try {
    env = await startPgEnv();
  } catch (err: unknown) {
    dockerSkipReason = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      // eslint-disable-next-line no-console
      console.warn(`\n[0152-ai-operator-sessions.spec] Docker NOT AVAILABLE, skipping. Reason: ${dockerSkipReason}\n`);
      return;
    }
    throw new Error(`Container start failed: ${dockerSkipReason}`);
  }
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await seedBefore(env);
  upSql = readFileSync(UP_PATH, "utf8");
  downSql = readFileSync(DOWN_PATH, "utf8");
  await env.admin.query(upSql);
  // Counted before any test's cleanup can delete rows.
  rowsAfterUp = (await env.admin.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${T}`)).rows[0]!.n;
  // Re-grant AFTER 0152: ensureAppRole's GRANT ON ALL TABLES only covers tables that exist at grant time.
  await ensureAppRole(env);
}, 180_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  if (skip() || !env) return;
  if ((await env.admin.query(`SELECT to_regclass($1) AS t`, [T])).rows[0].t !== null) {
    await env.admin.query(`DELETE FROM ${T}`);
  }
});

describe("0152: files exist", () => {
  it("up + down migration files are present", () => {
    expect(existsSync(UP_PATH)).toBe(true);
    expect(existsSync(DOWN_PATH)).toBe(true);
  });
});

describe("0152: no backfill", () => {
  it("the table is empty after the migration", async () => {
    if (skip()) return;
    expect(rowsAfterUp).toBe("0");
  });
});

describe("0152: table, indexes and policies", () => {
  it("has RLS enabled + forced, exactly SELECT, INSERT and UPDATE policies, and the live indexes", async () => {
    if (skip()) return;
    const a = guard().admin;
    const t = await a.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, [T]);
    expect(t.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const pol = await a.query<{ cmd: string }>(`SELECT cmd FROM pg_policies WHERE tablename = $1`, [T]);
    expect(pol.rows.map((r) => r.cmd).sort()).toEqual(["INSERT", "SELECT", "UPDATE"]);
    const idx = await a.query<{ indexname: string }>(`SELECT indexname FROM pg_indexes WHERE tablename = $1`, [T]);
    expect(idx.rows.map((r) => r.indexname)).toEqual(
      expect.arrayContaining(["uq_ai_operator_sessions_live_admission", "idx_ai_operator_sessions_device_live"]),
    );
  });
});

describe("0152: constraints", () => {
  it("stores only a 32-byte token hash, and each hash once (23514, 23505)", async () => {
    if (skip()) return;
    await expectCode(insertRow(guard(), { ...A, tokenHex: "ab".repeat(31) }), "23514");
    await insertRow(guard(), { ...A, tokenHex: "cd".repeat(32), ...ENDED });
    await expectCode(insertRow(guard(), { ...A, tokenHex: "cd".repeat(32) }), "23505");
  });

  it("accepts only the rt.pos.cashier_ai audience (23514)", async () => {
    if (skip()) return;
    await expectCode(insertRow(guard(), { ...A, audience: "rt.console" }), "23514");
  });

  it("bounds the lifetime to (0, 900] seconds (23514)", async () => {
    if (skip()) return;
    await expectCode(insertRow(guard(), { ...A, expiresAt: "2026-12-03T10:00:00Z" }), "23514");
    await expectCode(insertRow(guard(), { ...A, expiresAt: "2026-12-03T10:15:01Z" }), "23514");
    await insertRow(guard(), { ...A, expiresAt: "2026-12-03T10:15:00Z" });
  });

  it("accepts only the closed end_reason set, set together with ended_at (23514)", async () => {
    if (skip()) return;
    await expectCode(insertRow(guard(), { ...A, endedAt: "2026-12-03T10:01:00Z", endReason: "logged_out" }), "23514");
    await expectCode(insertRow(guard(), { ...A, endedAt: "2026-12-03T10:01:00Z" }), "23514");
    await expectCode(insertRow(guard(), { ...A, endReason: "client_end" }), "23514");
    await expectCode(insertRow(guard(), { ...A, endedAt: "2026-12-03T09:59:00Z", endReason: "client_end" }), "23514");
    for (const reason of [
      "expired",
      "client_end",
      "superseded",
      "admission_ended",
      "authorization_revoked",
      "cashier_ineligible",
      "cashier_suspended",
      "device_revoked",
    ]) {
      await insertRow(guard(), { ...A, endedAt: "2026-12-03T10:01:00Z", endReason: reason });
    }
  });

  it("holds at most one live session per admission (23505); ended ones and other admissions do not count", async () => {
    if (skip()) return;
    await insertRow(guard(), { ...A, ...ENDED });
    await insertRow(guard(), A);
    await expectCode(insertRow(guard(), A), "23505");
    await insertRow(guard(), { ...A, admission: ADMISSION_A2 });
  });

  it("the store and the admission must belong to the row's own tenant, and the device must exist (23503)", async () => {
    if (skip()) return;
    await expectCode(insertRow(guard(), { ...A, store: STORE_B }), "23503");
    await expectCode(insertRow(guard(), { ...A, admission: ADMISSION_B }), "23503");
    await expectCode(insertRow(guard(), { ...A, admission: id("0e999") }), "23503");
    await expectCode(insertRow(guard(), { ...A, device: id("0d999") }), "23503");
  });
});

describe("0152: tenant isolation under FORCE RLS as the app role", () => {
  it("reads only the own tenant; an unset or empty GUC reads nothing (no 22P02)", async () => {
    if (skip()) return;
    await insertRow(guard(), A);
    await insertRow(guard(), B);
    const count = (tenant: string | null): Promise<number> =>
      asTenant(tenant, async (c) => (await c.query(`SELECT 1 FROM ${T}`)).rowCount ?? 0);
    expect(await count(TENANT_A)).toBe(1);
    expect(await count(TENANT_B)).toBe(1);
    expect(await count(null)).toBe(0);
    expect(await count("")).toBe(0);
  });

  it("inserts only into the own tenant (42501 otherwise)", async () => {
    if (skip()) return;
    const own = await asTenant(TENANT_A, (c) => c.query(INSERT, params(A)));
    expect(own.rowCount).toBe(1);
    await expectCode(asTenant(TENANT_A, (c) => c.query(INSERT, params(B))), "42501");
    await expectCode(asTenant("", (c) => c.query(INSERT, params(A))), "42501");
  });

  it("ends only the own tenant's session, cannot move it to another tenant, and deletes nothing", async () => {
    if (skip()) return;
    await insertRow(guard(), A);
    await insertRow(guard(), B);
    const end = `UPDATE ${T} SET ended_at = created_at + interval '1 minute', end_reason = 'client_end' WHERE ended_at IS NULL`;
    const ended = await asTenant(TENANT_A, (c) => c.query(end));
    expect(ended.rowCount).toBe(1);
    await expectCode(
      asTenant(TENANT_A, (c) => c.query(`UPDATE ${T} SET tenant_id = $1 WHERE tenant_id = $2`, [TENANT_B, TENANT_A])),
      "42501",
    );
    const del = await asTenant(TENANT_A, (c) => c.query(`DELETE FROM ${T}`));
    expect(del.rowCount).toBe(0);
    const kept = await guard().admin.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${T}`);
    expect(kept.rows[0]!.n).toBe("2");
  });
});

describe("0152: down and up again", () => {
  it("reads nothing as a NOSUPERUSER owner under FORCE RLS with the GUC pre-set to '' (no 22P02)", async () => {
    if (skip()) return;
    await insertRow(guard(), A);
    const e = guard();
    await asMigrationOwner(e, { role: "mig_owner_0152", tables: [T], functions: [] }, async () => {
      const client = await e.admin.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL ROLE mig_owner_0152");
        await client.query("SELECT set_config('app.current_tenant', '', true)");
        const r = await client.query(`SELECT count(*)::int AS n FROM ${T}`);
        expect(r.rows[0]).toEqual({ n: 0 });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });
  });

  it("the down drops only this table, and the up re-applies cleanly", async () => {
    if (skip()) return;
    const a = guard().admin;
    await insertRow(guard(), A);
    const tablesBefore = (await a.query<{ n: string }>(`SELECT count(*)::text AS n FROM pg_tables WHERE schemaname = 'public'`)).rows[0]!.n;
    await a.query(downSql);
    expect((await a.query(`SELECT to_regclass($1) AS t`, [T])).rows[0]).toEqual({ t: null });
    const tablesAfter = (await a.query<{ n: string }>(`SELECT count(*)::text AS n FROM pg_tables WHERE schemaname = 'public'`)).rows[0]!.n;
    expect(Number(tablesAfter)).toBe(Number(tablesBefore) - 1);
    expect(await errorCode(() => a.query(upSql))).toBeNull();
    await ensureAppRole(guard());
    const back = await a.query(`SELECT relforcerowsecurity FROM pg_class WHERE relname = $1`, [T]);
    expect(back.rows[0]).toEqual({ relforcerowsecurity: true });
  });

  it("the down can be run again once the table is gone", async () => {
    if (skip()) return;
    const a = guard().admin;
    await a.query(downSql);
    expect(await errorCode(() => a.query(downSql))).toBeNull();
    expect(await errorCode(() => a.query(upSql))).toBeNull();
    await ensureAppRole(guard());
  });
});
