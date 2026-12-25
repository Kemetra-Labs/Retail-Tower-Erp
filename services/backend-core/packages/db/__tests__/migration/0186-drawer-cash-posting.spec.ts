/**
 * RTV-111: `0186_drawer_cash_posting` and `0187_drawer_cash_posting_unique_idx`, on a real PostgreSQL with every earlier
 * migration and shifts already recorded (the UPGRADE path):
 *   - an existing shift reads no answer, and neither it nor a legacy row can be given one later;
 *   - an adoption of a legacy row may set the answer; a recorded cash-up shift never changes it;
 *   - the settings table is FORCE RLS, own tenant only, with no delete;
 *   - `drawer_cash` posting rows: a store and no sale, one per (tenant, external_id);
 *   - the down refuses while a posting shift or a posting row exists (also as a NOSUPERUSER owner under FORCE RLS), else
 *     restores the 0070 guard and the 0158 CHECKs, and up and down re-run cleanly.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asApp, asMigrationOwner, errorCode } from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0186_drawer_cash_posting.sql";
const sqlOf = (name: string): string => readFileSync(resolve(DRIZZLE_DIR, name), "utf8");
const UP = sqlOf(UP_NAME);
const DOWN = sqlOf("0186_drawer_cash_posting.down.sql");
const INDEX_UP = sqlOf("0187_drawer_cash_posting_unique_idx.sql");
const INDEX_DOWN = sqlOf("0187_drawer_cash_posting_unique_idx.down.sql");

const id = (n: string): string => `0a000000-0000-7000-8000-000001110${n}`;
const TENANT_A = id("a01");
const TENANT_B = id("b01");
const STORE = id("a11");
const STORE_B = id("b11");
const USER = id("a21");
const HASH = createHash("sha256").update("rtv111").digest();

let env: PgTestEnv | null = null;
let oldShift = "";

const skip = (): boolean => env === null && process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1";
function pg(): PgTestEnv {
  if (!env) throw new Error("env not initialized");
  return env;
}

/** A till of its own for every shift, so that the one-open-shift rule never interferes. */
async function newDevice(): Promise<string> {
  const device = randomUUID();
  await pg().admin.query(`INSERT INTO devices (id, tenant_id, store_id, label, token_hash) VALUES ($1, $2, $3, $4, $5)`, [
    device,
    TENANT_A,
    STORE,
    `till-${device}`,
    createHash("sha256").update(device).digest(),
  ]);
  return device;
}

async function legacyShift(): Promise<string> {
  const shiftId = randomUUID();
  await pg().admin.query(
    `INSERT INTO shifts (shift_id, tenant_id, store_id, opening_cashier_user_id, opening_device_id, opened_at)
     VALUES ($1, $2, $3, $4, $5, now() - interval '1 hour')`,
    [shiftId, TENANT_A, STORE, USER, await newDevice()],
  );
  return shiftId;
}

const adopt = (shiftId: string, set = ""): Promise<unknown> =>
  pg().admin.query(
    `UPDATE shifts SET source = 'cash_up', currency_code = 'EGP', opening_float = 500, business_date = current_date,
            received_at = now(), recorded_by_user_id = $2, payload_hash = $3 ${set}
      WHERE shift_id = $1`,
    [shiftId, USER, HASH],
  );

async function answerOf(shiftId: string): Promise<boolean | null> {
  const r = await pg().admin.query<{ p: boolean | null }>(`SELECT posts_drawer_cash AS p FROM shifts WHERE shift_id = $1`, [shiftId]);
  return r.rows[0]!.p;
}

/** A close as an API older than 0186 writes it: no posting day. */
const oldClose = (shiftId: string, variance: number): Promise<unknown> =>
  pg().admin.query(
    `INSERT INTO shift_closes (shift_id, tenant_id, store_id, device_id, currency_code, closed_at, closing_user_id, close_kind, opening_float,
                               cash_sales_total, cash_refunds_total, pay_in_total, pay_out_total, expected_cash, counted_cash, variance, sale_count,
                               recorded_by_user_id, received_at, payload_hash)
     SELECT shift_id, tenant_id, store_id, opening_device_id, currency_code, now(), $2, 'normal', opening_float, 0, 0, 0, 0, opening_float,
            opening_float + $3::numeric, $3::numeric, 0, $2, now(), $4 FROM shifts WHERE shift_id = $1`,
    [shiftId, USER, variance, HASH],
  );

interface PostingRow {
  readonly externalId: string;
  readonly store?: string | null;
  readonly tenant?: string;
  readonly kind?: string;
}

const insertPosting = (o: PostingRow): Promise<unknown> =>
  pg().admin.query(
    `INSERT INTO erpnext_posting_status (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id,
                                         payload_hash, status)
     VALUES (gen_random_uuid(), $1, $2, NULL, $3, gen_random_uuid(), 'retail-tower', $4, repeat('a', 64), 'pending')`,
    [o.tenant ?? TENANT_A, o.store === undefined ? STORE : o.store, o.kind ?? "drawer_cash", o.externalId],
  );

/** The guard forbids removing a cash-up shift: the operator's explicit step before the down, with triggers off. */
const forgetAnswers = (): Promise<unknown> =>
  pg().admin.query(
    `SET session_replication_role = replica; UPDATE shifts SET posts_drawer_cash = NULL WHERE posts_drawer_cash; SET session_replication_role = DEFAULT`,
  );

/** The down on its own connection: its refusal leaves that session aborted. */
async function runDown(role?: string): Promise<string | null> {
  const client = await pg().admin.connect();
  try {
    if (role !== undefined) await client.query(`SET ROLE ${role}`);
    return await errorCode(() => client.query(DOWN));
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.query("RESET ROLE").catch(() => undefined);
    client.release();
  }
}

const guardAllowsAnswer = async (): Promise<boolean> =>
  (await pg().admin.query<{ d: string }>(`SELECT pg_get_functiondef('shifts_cash_up_guard'::regproc) AS d`)).rows[0]!.d.includes(
    "posts_drawer_cash",
  );

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err: unknown) {
    if (skip()) return;
    throw err;
  }
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await env.admin.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'rtv111-a', 'A'), ($2, 'rtv111-b', 'B')`, [TENANT_A, TENANT_B]);
  await env.admin.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $2, 'A1', 'A1'), ($3, $4, 'B1', 'B1')`, [
    STORE,
    TENANT_A,
    STORE_B,
    TENANT_B,
  ]);
  await env.admin.query(`INSERT INTO users (id, email) VALUES ($1, 'c@rtv111.example')`, [USER]);
  oldShift = await legacyShift();
  await adopt(oldShift);
  await env.admin.query(UP);
  await env.admin.query(INDEX_UP);
  await ensureAppRole(env);
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

describe("0186 the answer stored on a shift", () => {
  it("a shift recorded before the migration has none, and never gets one", async () => {
    if (skip()) return;
    expect(await answerOf(oldShift)).toBeNull();
    for (const value of ["true", "false"]) {
      expect(await errorCode(() => pg().admin.query(`UPDATE shifts SET posts_drawer_cash = ${value} WHERE shift_id = $1`, [oldShift]))).toBe("42501");
    }
  });

  it("a legacy row holds none until it is adopted; then it is fixed", async () => {
    if (skip()) return;
    const shiftId = await legacyShift();
    expect(await errorCode(() => pg().admin.query(`UPDATE shifts SET posts_drawer_cash = true WHERE shift_id = $1`, [shiftId]))).toBe("23514");
    await adopt(shiftId, ", posts_drawer_cash = false");
    expect(await answerOf(shiftId)).toBe(false);
    expect(await errorCode(() => pg().admin.query(`UPDATE shifts SET posts_drawer_cash = true WHERE shift_id = $1`, [shiftId]))).toBe("42501");
  });
});

describe("0186 a close without its posting day", () => {
  it("is refused on a shift that posts, unless its drawer agreed", async () => {
    if (skip()) return;
    const shiftId = await legacyShift();
    await adopt(shiftId, ", posts_drawer_cash = true");
    expect(await errorCode(() => oldClose(shiftId, -5))).toBe("55000");
    expect(await errorCode(() => oldClose(shiftId, 0))).toBeNull();
    const silent = await legacyShift();
    await adopt(silent);
    expect(await errorCode(() => oldClose(silent, -5))).toBeNull();
    await forgetAnswers();
  });
});

describe("0186 tenant_drawer_cash_settings", () => {
  const insert = `INSERT INTO tenant_drawer_cash_settings (tenant_id, posting_enabled, posting_changed_at, posting_changed_by)
                  VALUES ($1, false, now(), $2)`;

  it("is FORCE RLS with SELECT, INSERT and UPDATE policies only", async () => {
    if (skip()) return;
    const t = await pg().admin.query(`SELECT relrowsecurity AS r, relforcerowsecurity AS f FROM pg_class WHERE relname = 'tenant_drawer_cash_settings'`);
    expect(t.rows).toEqual([{ r: true, f: true }]);
    const p = await pg().admin.query<{ cmd: string }>(`SELECT cmd FROM pg_policies WHERE tablename = 'tenant_drawer_cash_settings' ORDER BY cmd`);
    expect(p.rows.map((x) => x.cmd)).toEqual(["INSERT", "SELECT", "UPDATE"]);
  });

  it("a tenant writes and reads its own row only", async () => {
    if (skip()) return;
    await pg().admin.query(insert, [TENANT_B, USER]);
    await asApp(pg(), TENANT_A, async (c) => {
      expect((await c.query(`SELECT 1 FROM tenant_drawer_cash_settings`)).rowCount).toBe(0);
      expect((await c.query(`UPDATE tenant_drawer_cash_settings SET posting_enabled = true`)).rowCount).toBe(0);
      expect((await c.query(insert, [TENANT_A, USER])).rowCount).toBe(1);
    });
    await asApp(pg(), TENANT_A, async (c) => {
      expect(await errorCode(() => c.query(insert, [TENANT_B, USER]))).toBe("42501");
    });
    await pg().admin.query(`DELETE FROM tenant_drawer_cash_settings`);
  });
});

describe("0186 and 0187: drawer_cash posting rows", () => {
  it("carry a store and no sale, once per external id and tenant; an unknown kind stays refused", async () => {
    if (skip()) return;
    await insertPosting({ externalId: "drawer_cash:movement:1" });
    expect(await errorCode(() => insertPosting({ externalId: "drawer_cash:movement:1" }))).toBe("23505");
    await insertPosting({ externalId: "drawer_cash:movement:1", tenant: TENANT_B, store: STORE_B });
    expect(await errorCode(() => insertPosting({ externalId: "drawer_cash:movement:2", store: null }))).toBe("23514");
    expect(await errorCode(() => insertPosting({ externalId: "x", kind: "drawer" }))).toBe("23514");
  });
});

describe("0186 down", () => {
  it("refuses while a posting row exists, also as a non-superuser owner", async () => {
    if (skip()) return;
    expect(await runDown()).toBe("P0001");
    const owner = { role: "rtv111_migration_owner", tables: ["tenants", "shifts", "erpnext_posting_status"], functions: [] };
    expect(await asMigrationOwner(pg(), owner, () => runDown(owner.role))).toBe("P0001");
    await pg().admin.query(`DELETE FROM erpnext_posting_status WHERE kind = 'drawer_cash'`);
  });

  it("refuses while a shift posts", async () => {
    if (skip()) return;
    const shiftId = await legacyShift();
    await adopt(shiftId, ", posts_drawer_cash = true");
    expect(await runDown()).toBe("P0001");
    const owner = { role: "rtv111_migration_owner", tables: ["tenants", "shifts", "erpnext_posting_status"], functions: [] };
    expect(await asMigrationOwner(pg(), owner, () => runDown(owner.role))).toBe("P0001");
    await forgetAnswers();
  });

  it("restores the earlier guard and CHECKs, and both directions re-run", async () => {
    if (skip()) return;
    await pg().admin.query(INDEX_DOWN);
    expect(await runDown()).toBeNull();
    expect(await runDown()).toBeNull();
    expect(await guardAllowsAnswer()).toBe(false);
    expect((await pg().admin.query(`SELECT to_regclass('tenant_drawer_cash_settings') AS t`)).rows).toEqual([{ t: null }]);
    expect(await errorCode(() => insertPosting({ externalId: "drawer_cash:movement:3" }))).toBe("23514");
    await insertPosting({ externalId: "goods_receipt:3", kind: "purchase_receipt" });
    // No trigger is left that reads the dropped columns.
    const after = await legacyShift();
    await adopt(after);
    expect(await errorCode(() => oldClose(after, -5))).toBeNull();
    expect((await pg().admin.query(`SELECT 1 FROM pg_trigger WHERE tgname LIKE '%_posting_day'`)).rowCount).toBe(0);

    await pg().admin.query(UP);
    await pg().admin.query(UP);
    await pg().admin.query(INDEX_UP);
    expect(await guardAllowsAnswer()).toBe(true);
    await insertPosting({ externalId: "drawer_cash:movement:3" });
  });
});
