/**
 * RT-1636 (RT-1491 slice C, Gaps 1 and 3): `0148_device_event_seq` migration test.
 *
 * Validates `packages/db/drizzle/0148_device_event_seq.sql` (+ `.down.sql`):
 *   - `device_event_seqs`: one row per (device, seq); a duplicate is refused by the
 *     primary key (23505) and `ON CONFLICT DO NOTHING` leaves the first row;
 *   - the seq is bounded 1..2^53-1 and the kind is sale, void or return (23514);
 *   - FORCE RLS isolates tenants for SELECT and INSERT; the app role cannot UPDATE
 *     or DELETE a row (no policy);
 *   - two nullable `device_health` columns, both NULL (unknown) or both set, with
 *     last_issued >= floor >= 0;
 *   - UP -> DOWN -> UP round-trips and the down drops only its own objects.
 *
 * Docker policy: missing Docker is a HARD failure unless
 * MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_PATH = resolve(DRIZZLE_DIR, "0148_device_event_seq.sql");
const DOWN_PATH = resolve(DRIZZLE_DIR, "0148_device_event_seq.down.sql");

const TENANT_A = "01480000-0000-7000-8000-00000000a001";
const TENANT_B = "01480000-0000-7000-8000-00000000b001";
const STORE_A = "01480000-0000-7000-8000-00000000a002";
const STORE_B = "01480000-0000-7000-8000-00000000b002";
const DEV_A = "01480000-0000-7000-8000-00000000a0d1";
const DEV_B = "01480000-0000-7000-8000-00000000b0d1";

let env: PgTestEnv | null = null;
let dockerSkipReason: string | null = null;
let upSql = "";
let downSql = "";

const skip = (): boolean => dockerSkipReason !== null && process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1";

function guard(): PgTestEnv {
  if (!env) throw new Error(`Docker unavailable: ${dockerSkipReason}`);
  return env;
}

/** Apply every migration with a basename lexically < 0148. */
async function applyPreMigrations(pgEnv: PgTestEnv): Promise<void> {
  const guardBasename = basename(UP_PATH);
  const upFiles = readdirSync(DRIZZLE_DIR)
    .filter((n) => /^\d{4}_.+\.sql$/.test(n) && !n.endsWith(".down.sql"))
    .filter((n) => n.localeCompare(guardBasename) < 0)
    .sort();
  for (const name of upFiles) await pgEnv.admin.query(readFileSync(resolve(DRIZZLE_DIR, name), "utf8"));
  await ensureAppRole(pgEnv);
}

const INSERT_SEQ = `INSERT INTO device_event_seqs (tenant_id, device_id, device_seq, event_kind) VALUES ($1, $2, $3, $4)`;

beforeAll(async () => {
  try {
    env = await startPgEnv();
    await applyPreMigrations(env);
  } catch (err: unknown) {
    dockerSkipReason = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      // eslint-disable-next-line no-console
      console.warn(`\n[0148-device-event-seq.spec] Docker NOT AVAILABLE, skipping. Reason: ${dockerSkipReason}\n`);
      return;
    }
    throw new Error(`Container start failed: ${dockerSkipReason}`);
  }
  upSql = readFileSync(UP_PATH, "utf8");
  downSql = readFileSync(DOWN_PATH, "utf8");
  const a = env.admin;
  await a.query(`INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'sq-a', 'Seq A', 'USD'), ($2, 'sq-b', 'Seq B', 'USD')`, [
    TENANT_A,
    TENANT_B,
  ]);
  await a.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $3, 'A', 'A'), ($2, $4, 'B', 'B')`, [STORE_A, STORE_B, TENANT_A, TENANT_B]);
  for (const [id, tenant, store] of [
    [DEV_A, TENANT_A, STORE_A],
    [DEV_B, TENANT_B, STORE_B],
  ]) {
    await a.query(`INSERT INTO devices (id, tenant_id, store_id, token_hash) VALUES ($1::uuid, $2, $3, decode(md5($1::text), 'hex'))`, [id, tenant, store]);
    await a.query(`INSERT INTO device_health (device_id, tenant_id, last_seen_at) VALUES ($1, $2, now())`, [id, tenant]);
  }
  await a.query(upSql);
  await ensureAppRole(env);
}, 180_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

describe("0148: files exist", () => {
  it("up + down migration files are present", () => {
    expect(existsSync(UP_PATH)).toBe(true);
    expect(existsSync(DOWN_PATH)).toBe(true);
  });
});

describe("0148: device_event_seqs", () => {
  it("records a seq once; a duplicate is refused by the key and ON CONFLICT DO NOTHING keeps the first row", async () => {
    if (skip()) return;
    const a = guard().admin;
    await a.query(INSERT_SEQ, [TENANT_A, DEV_A, 1, "sale"]);
    await expect(a.query(INSERT_SEQ, [TENANT_A, DEV_A, 1, "void"])).rejects.toMatchObject({ code: "23505" });
    const replay = await a.query(`${INSERT_SEQ} ON CONFLICT (device_id, device_seq) DO NOTHING`, [TENANT_A, DEV_A, 1, "return"]);
    expect(replay.rowCount).toBe(0);
    const rows = await a.query(`SELECT event_kind FROM device_event_seqs WHERE device_id = $1 AND device_seq = 1`, [DEV_A]);
    expect(rows.rows).toEqual([{ event_kind: "sale" }]);
  });

  it.each<[string, number, string]>([
    ["a zero seq", 0, "sale"],
    ["a negative seq", -1, "sale"],
    ["a seq above 2^53-1", 9007199254740992, "sale"],
    ["an unknown kind", 2, "refund"],
  ])("refuses %s (23514)", async (_why, seq, kind) => {
    if (skip()) return;
    await expect(guard().admin.query(INSERT_SEQ, [TENANT_A, DEV_A, seq, kind])).rejects.toMatchObject({ code: "23514" });
  });

  it("isolates tenants: a tenant sees and writes only its own rows, and the app role cannot update or delete", async () => {
    if (skip()) return;
    await guard().admin.query(INSERT_SEQ, [TENANT_B, DEV_B, 5, "sale"]);
    const client = await guard().app.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_tenant', $1, true)", [TENANT_A]);
      const seen = await client.query(`SELECT device_id FROM device_event_seqs WHERE device_id = ANY($1)`, [[DEV_A, DEV_B]]);
      expect(seen.rows.every((r: { device_id: string }) => r.device_id === DEV_A)).toBe(true);
      await client.query("SAVEPOINT s");
      await expect(client.query(INSERT_SEQ, [TENANT_B, DEV_B, 6, "sale"])).rejects.toMatchObject({ code: "42501" });
      await client.query("ROLLBACK TO SAVEPOINT s");
      await expect(client.query(INSERT_SEQ, [TENANT_A, DEV_A, 9, "void"])).resolves.toBeDefined();
      const upd = await client.query(`UPDATE device_event_seqs SET event_kind = 'void' WHERE device_id = $1`, [DEV_A]);
      expect(upd.rowCount).toBe(0);
      const del = await client.query(`DELETE FROM device_event_seqs WHERE device_id = $1`, [DEV_A]);
      expect(del.rowCount).toBe(0);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });
});

describe("0148: the device_health sequence window", () => {
  const setWindow = (floor: number | null, last: number | null): Promise<unknown> =>
    guard().admin.query(`UPDATE device_health SET device_seq_floor = $2, device_seq_last_issued = $3 WHERE device_id = $1`, [DEV_A, floor, last]);

  it("is NULL (unknown) on an existing row, and stores a window, an empty window and unknown", async () => {
    if (skip()) return;
    const row = await guard().admin.query(`SELECT device_seq_floor, device_seq_last_issued FROM device_health WHERE device_id = $1`, [DEV_B]);
    expect(row.rows).toEqual([{ device_seq_floor: null, device_seq_last_issued: null }]);
    await expect(setWindow(100, 105)).resolves.toBeDefined();
    await expect(setWindow(7, 7)).resolves.toBeDefined();
    await expect(setWindow(null, null)).resolves.toBeDefined();
  });

  it.each<[string, number | null, number | null]>([
    ["a floor alone", 1, null],
    ["a last_issued alone", null, 1],
    ["last_issued below the floor", 10, 9],
    ["a negative floor", -1, 0],
  ])("refuses %s (23514)", async (_why, floor, last) => {
    if (skip()) return;
    await expect(setWindow(floor, last)).rejects.toMatchObject({ code: "23514" });
  });
});

describe("0148: UP -> DOWN -> UP", () => {
  it("drops the table and only the two columns and their constraints, keeps every health row, and comes back", async () => {
    if (skip()) return;
    const e = guard();
    const rowsBefore = (await e.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM device_health`)).rows[0]?.n;
    await e.admin.query(downSql);
    expect((await e.admin.query(`SELECT to_regclass('device_event_seqs') AS t`)).rows[0]).toEqual({ t: null });
    const cols = await e.admin.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = 'device_health' AND column_name IN ('device_seq_floor', 'device_seq_last_issued')`,
    );
    expect(cols.rowCount).toBe(0);
    expect((await e.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM device_health`)).rows[0]?.n).toBe(rowsBefore);
    await e.admin.query(downSql);
    await e.admin.query(upSql);
    expect((await e.admin.query(`SELECT to_regclass('device_event_seqs') AS t`)).rows[0]).toEqual({ t: "device_event_seqs" });
  });
});
