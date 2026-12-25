/**
 * RTV-133: `0195_posting_resolution_vat_treatment` migration test ([GATED] migration).
 *
 * Applies every migration before 0195 against a real Postgres, seeds a frozen resolution line, applies 0195 as the
 * runner does (one `query()` for the file) as the NOSUPERUSER migration owner, and proves: the line survives as "never
 * recorded" (NULL); the CHECK is validated, accepts the five categories and refuses any other; UP -> DOWN -> UP
 * round-trips, and the down is rerunnable.
 */
import { resolve } from "node:path";

import { DRIZZLE_DIR, startEnvBefore } from "../_helpers/migration-before";
import { asMigrationOwner, runSqlFile } from "../_helpers/migration-spec";
import { stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const UP_NAME = "0195_posting_resolution_vat_treatment.sql";
const UP_PATH = resolve(DRIZZLE_DIR, UP_NAME);
const DOWN_PATH = resolve(DRIZZLE_DIR, "0195_posting_resolution_vat_treatment.down.sql");
const CHECK = "erpnext_posting_resolution_vat_treatment_valid";

const id = (n: string): string => `19500000-0000-7000-8000-0000000${n}`;
const TENANT = id("0a001");
const STORE = id("0a011");
const ACTOR = id("0a021");
const SALE = id("0a031");
const LINE = id("0a041");
const INTENT = id("0a051");

let env: PgTestEnv | null = null;
const skip = (): boolean => env === null;
function pg(): PgTestEnv {
  if (!env) throw new Error("env not initialized");
  return env;
}

async function insertLine(version: number, treatment: string): Promise<string | null> {
  try {
    await pg().admin.query(
      `INSERT INTO erpnext_posting_resolution
         (tenant_id, intent_id, resolution_version, sale_line_id, erpnext_item_ref, item_map_id,
          warehouse_ref, warehouse_map_id, resolved_by, vat_treatment)
       VALUES ($1, $2, $3, $4, 'ITEM-1', gen_random_uuid(), 'WH-1', gen_random_uuid(), 'system', $5)`,
      [TENANT, INTENT, version, LINE, treatment],
    );
    return null;
  } catch (err: unknown) {
    return (err as { code?: string }).code ?? String(err);
  }
}

/** [the column exists, the CHECK is there and validated] */
async function shape(): Promise<[boolean, boolean]> {
  const c = await pg().admin.query(
    `SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'erpnext_posting_resolution' AND column_name = 'vat_treatment'`,
  );
  const k = await pg().admin.query(`SELECT 1 FROM pg_constraint WHERE conname = $1 AND convalidated`, [CHECK]);
  return [c.rowCount === 1, k.rowCount === 1];
}

beforeAll(async () => {
  env = await startEnvBefore(UP_NAME, "0195 spec");
  if (env === null) return;
  const a = env.admin;
  await a.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'rtv133-mig', 'T')`, [TENANT]);
  await a.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $2, 'S', 'S')`, [STORE, TENANT]);
  await a.query(`INSERT INTO users (id, email) VALUES ($1, 'a@rtv133.example')`, [ACTOR]);
  await a.query(
    `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date,
                        source_system, external_id, payload_hash, created_by)
     VALUES ($1, $2, $3, 'EGP', 10, now(), current_date, 'pos-0195', 'sale-0195', repeat('c', 64), $4)`,
    [SALE, TENANT, STORE, ACTOR],
  );
  await a.query(
    `INSERT INTO sale_lines (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity,
                             line_amount, unit)
     VALUES ($1, $2, $3, $4, 'L', 10, 'EGP', 1, 10, 'pcs')`,
    [LINE, SALE, TENANT, STORE],
  );
  await a.query(
    `INSERT INTO erpnext_posting_status
       (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id,
        payload_hash, status, current_resolution_version)
     VALUES ($1, $2, $3, $4, 'sale_post', $4, 'pos-0195', 'sale-0195', repeat('a', 64), 'pending', 1)`,
    [INTENT, TENANT, STORE, SALE],
  );
  await a.query(
    `INSERT INTO erpnext_posting_resolution
       (tenant_id, intent_id, resolution_version, sale_line_id, erpnext_item_ref, item_map_id,
        warehouse_ref, warehouse_map_id, resolved_by)
     VALUES ($1, $2, 1, $3, 'ITEM-1', gen_random_uuid(), 'WH-1', gen_random_uuid(), 'system')`,
    [TENANT, INTENT, LINE],
  );
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

describe("0195", () => {
  it("up, as the migration owner: the existing line stays, with no category recorded; the CHECK is validated", async () => {
    if (skip()) return;
    expect(await shape()).toEqual([false, false]);
    const owner = { role: "rtv133_up_owner", tables: ["erpnext_posting_resolution"], functions: [] };
    await asMigrationOwner(pg(), owner, async () => {
      expect(await runSqlFile(pg(), UP_PATH, owner.role)).toBeNull();
    });
    expect(await shape()).toEqual([true, true]);
    const r = await pg().admin.query(`SELECT vat_treatment FROM erpnext_posting_resolution WHERE intent_id = $1`, [INTENT]);
    expect(r.rows).toEqual([{ vat_treatment: null }]);
  });

  it("accepts the five categories and refuses any other", async () => {
    if (skip()) return;
    const accepted = ["standard", "zero_rated", "exempt", "other", "unclassified"];
    for (const [i, t] of accepted.entries()) expect(await insertLine(10 + i, t)).toBeNull();
    for (const t of ["", "0%", "Standard"]) expect(await insertLine(30, t)).toBe("23514");
  });

  it("UP -> DOWN -> UP round-trips, also with categories recorded; the down is rerunnable", async () => {
    if (skip()) return;
    const owner = { role: "rtv133_roundtrip_owner", tables: ["erpnext_posting_resolution"], functions: [] };
    await asMigrationOwner(pg(), owner, async () => {
      expect(await runSqlFile(pg(), DOWN_PATH, owner.role)).toBeNull();
      expect(await shape()).toEqual([false, false]);
      expect(await runSqlFile(pg(), DOWN_PATH, owner.role)).toBeNull();
      expect(await runSqlFile(pg(), UP_PATH, owner.role)).toBeNull();
    });
    expect(await shape()).toEqual([true, true]);
    const r = await pg().admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM erpnext_posting_resolution WHERE intent_id = $1`,
      [INTENT],
    );
    expect(r.rows[0]!.n).toBe(6);
  });
});
