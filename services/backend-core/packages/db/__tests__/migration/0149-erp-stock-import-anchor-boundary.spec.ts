/**
 * RT-1630 (RT-1384 Option B): `0149_erp_stock_import_anchor_boundary` migration test.
 *
 * Validates `packages/db/drizzle/0149_erp_stock_import_anchor_boundary.sql` (+ `.down.sql`):
 *   - the findings kind CHECK admits `anchor_boundary`, keeps every 0096 kind,
 *     still refuses an unknown kind, and is VALIDATED (a finding recorded
 *     before 0149 stays valid);
 *   - an `anchor_boundary` finding names its row (the 0096 row_required CHECK);
 *   - tenant isolation on the findings table (FORCE RLS) is unchanged;
 *   - the down REFUSES while an `anchor_boundary` finding exists, also as a
 *     NOSUPERUSER, NOBYPASSRLS migration owner; once there is none it restores
 *     the 0096 CHECK, is rerunnable, and the up applies again.
 *
 * Docker policy: missing Docker is a HARD failure unless
 * MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asApp, asMigrationOwner, runSqlFile } from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0149_erp_stock_import_anchor_boundary.sql";
const UP_PATH = resolve(DRIZZLE_DIR, UP_NAME);
const DOWN_PATH = resolve(DRIZZLE_DIR, "0149_erp_stock_import_anchor_boundary.down.sql");

const id = (n: string): string => `01490000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const STORE_A = id("0a011");
const STORE_B = id("0b011");
const MAP_A = id("0a041");
const MAP_B = id("0b041");
const RUN_A = id("0a061");
const RUN_B = id("0b061");
const PAGE_A = id("0a071");
const PAGE_B = id("0b071");
const ROW_A = id("0a081");
const ROW_B = id("0b081");
const ACTOR = id("0a0a1");

const OLD_KINDS = [
  "unattributed_erp_movement",
  "unknown_item",
  "uom_mismatch",
  "unkeyable_row",
  "quantity_precision",
  "duplicate_effect_key",
  "tracking_mismatch",
];
const OWNER_TABLES = ["erp_stock_import_findings", "tenants"];

let env: PgTestEnv | null = null;
let dockerSkipReason: string | null = null;

const skip = (): boolean => dockerSkipReason !== null && process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1";

function guard(): PgTestEnv {
  if (!env) throw new Error(`Docker unavailable: ${dockerSkipReason}`);
  return env;
}

const INSERT_FINDING = `INSERT INTO erp_stock_import_findings (id, tenant_id, store_id, page_id, row_id, erpnext_warehouse_ref, kind)
                        VALUES ($1, $2, $3, $4, $5, 'WH', $6)`;

async function seedTenant(e: PgTestEnv, t: { tenant: string; store: string; map: string; run: string; page: string; row: string; slug: string }) {
  const a = e.admin;
  await a.query(`INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, $2, $2, 'USD')`, [t.tenant, t.slug]);
  await a.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $2, 'S', 'S')`, [t.store, t.tenant]);
  await a.query(
    `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref, set_by, version)
     VALUES ($1, $2, $3, 'stock', 'WH', $4, 1)`,
    [t.map, t.tenant, t.store, ACTOR],
  );
  await a.query(
    `INSERT INTO erp_stock_import_runs
       (id, tenant_id, store_id, warehouse_map_id, erpnext_warehouse_ref, status, settle_seconds, overlap_seconds, ended_at)
     VALUES ($1, $2, $3, $4, 'WH', 'completed', 300, 3900, now())`,
    [t.run, t.tenant, t.store, t.map],
  );
  await a.query(`INSERT INTO erp_stock_import_pages (id, tenant_id, run_id, page_seq, max_rows) VALUES ($1, $2, $3, 0, 100)`, [
    t.page,
    t.tenant,
    t.run,
  ]);
  await a.query(
    `INSERT INTO erp_stock_import_rows
       (id, tenant_id, store_id, page_id, erpnext_warehouse_ref, ledger_entry_ref, entry_index, voucher_type,
        voucher_no, erpnext_item_ref, creation, is_cancelled, actual_qty, stock_uom, outcome, effect_id)
     VALUES ($1, $2, $3, $4, 'WH', $5, 0, 'Purchase Receipt', 'PR-1', 'ITEM', now(), false, 1, 'ea', 'finding', NULL)`,
    [t.row, t.tenant, t.store, t.page, `SLE-${t.slug}`],
  );
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err: unknown) {
    dockerSkipReason = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      // eslint-disable-next-line no-console
      console.warn(`\n[0149-erp-stock-import-anchor-boundary.spec] Docker NOT AVAILABLE, skipping. Reason: ${dockerSkipReason}\n`);
      return;
    }
    throw new Error(`Container start failed: ${dockerSkipReason}`);
  }
  // Only a Docker start failure may be skipped: a migration error fails the suite.
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await seedTenant(env, { tenant: TENANT_A, store: STORE_A, map: MAP_A, run: RUN_A, page: PAGE_A, row: ROW_A, slug: "ab-a" });
  await seedTenant(env, { tenant: TENANT_B, store: STORE_B, map: MAP_B, run: RUN_B, page: PAGE_B, row: ROW_B, slug: "ab-b" });
  // A finding recorded BEFORE 0149: it must stay valid under the widened CHECK.
  await env.admin.query(INSERT_FINDING, [id("0a091"), TENANT_A, STORE_A, PAGE_A, ROW_A, "unknown_item"]);
  await env.admin.query(readFileSync(UP_PATH, "utf8"));
  await ensureAppRole(env);
}, 180_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

describe("0149: files exist", () => {
  it("up + down migration files are present", () => {
    expect(existsSync(UP_PATH)).toBe(true);
    expect(existsSync(DOWN_PATH)).toBe(true);
  });
});

describe("0149: the findings kind CHECK", () => {
  it("is validated and keeps the finding recorded before 0149", async () => {
    if (skip()) return;
    const c = await guard().admin.query<{ convalidated: boolean }>(
      `SELECT convalidated FROM pg_constraint
        WHERE conrelid = 'erp_stock_import_findings'::regclass AND conname = 'erp_stock_import_findings_kind_allowed'`,
    );
    expect(c.rows).toEqual([{ convalidated: true }]);
    const old = await guard().admin.query(`SELECT kind FROM erp_stock_import_findings WHERE id = $1`, [id("0a091")]);
    expect(old.rows).toEqual([{ kind: "unknown_item" }]);
  });

  it("admits anchor_boundary and every 0096 row kind, as the app role under the tenant's GUC", async () => {
    if (skip()) return;
    await asApp(guard(), TENANT_A, async (client) => {
      for (const [i, kind] of [...OLD_KINDS, "anchor_boundary"].entries()) {
        await client.query(INSERT_FINDING, [id(`0a1${String(i).padStart(2, "0")}`), TENANT_A, STORE_A, PAGE_A, ROW_A, kind]);
      }
    });
  });

  it("refuses an unknown kind and a page-level anchor_boundary (23514)", async () => {
    if (skip()) return;
    await asApp(guard(), TENANT_A, async (client) => {
      await client.query("SAVEPOINT s");
      await expect(client.query(INSERT_FINDING, [id("0a201"), TENANT_A, STORE_A, PAGE_A, ROW_A, "anchor_margin"])).rejects.toMatchObject({
        code: "23514",
      });
      await client.query("ROLLBACK TO SAVEPOINT s");
      await expect(client.query(INSERT_FINDING, [id("0a202"), TENANT_A, STORE_A, PAGE_A, null, "anchor_boundary"])).rejects.toMatchObject({
        code: "23514",
      });
    });
  });
});

describe("0149: tenant isolation (the existing FORCE RLS on findings)", () => {
  it("shows a tenant its own anchor_boundary findings only, and refuses one for another tenant", async () => {
    if (skip()) return;
    await guard().admin.query(INSERT_FINDING, [id("0b301"), TENANT_B, STORE_B, PAGE_B, ROW_B, "anchor_boundary"]);
    try {
      await asApp(guard(), TENANT_A, async (client) => {
        const seen = await client.query(`SELECT id FROM erp_stock_import_findings WHERE kind = 'anchor_boundary'`);
        expect(seen.rows).toEqual([]);
        await expect(client.query(INSERT_FINDING, [id("0a302"), TENANT_B, STORE_B, PAGE_B, ROW_B, "anchor_boundary"])).rejects.toMatchObject({
          code: "42501",
        });
      });
    } finally {
      await guard().admin.query(`DELETE FROM erp_stock_import_findings WHERE id = $1`, [id("0b301")]);
    }
  });
});

describe("0149: down", () => {
  const kindCheck = async (): Promise<string> =>
    (
      await guard().admin.query<{ def: string }>(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conrelid = 'erp_stock_import_findings'::regclass AND conname = 'erp_stock_import_findings_kind_allowed'`,
      )
    ).rows[0]!.def;

  it("refuses while an anchor_boundary finding exists, also as a NOSUPERUSER migration owner", async () => {
    if (skip()) return;
    const e = guard();
    await e.admin.query(INSERT_FINDING, [id("0b401"), TENANT_B, STORE_B, PAGE_B, ROW_B, "anchor_boundary"]);
    try {
      expect(await runSqlFile(e, DOWN_PATH)).toBe("P0001");
      const owner = { role: "rt1630_refuse_owner", tables: OWNER_TABLES, functions: [] };
      await asMigrationOwner(e, owner, async () => {
        expect(await runSqlFile(e, DOWN_PATH, owner.role)).toBe("P0001");
      });
      expect(await kindCheck()).toContain("anchor_boundary");
    } finally {
      await e.admin.query(`DELETE FROM erp_stock_import_findings WHERE id = $1`, [id("0b401")]);
    }
  });

  it("restores the 0096 CHECK once none exists, keeps the old findings, is rerunnable, and the up applies again", async () => {
    if (skip()) return;
    const e = guard();
    const owner = { role: "rt1630_down_owner", tables: OWNER_TABLES, functions: [] };
    await asMigrationOwner(e, owner, async () => {
      expect(await runSqlFile(e, DOWN_PATH, owner.role)).toBeNull();
      expect(await kindCheck()).not.toContain("anchor_boundary");
      for (const kind of OLD_KINDS) expect(await kindCheck()).toContain(kind);
      expect(await runSqlFile(e, DOWN_PATH, owner.role)).toBeNull();
      expect(await runSqlFile(e, UP_PATH, owner.role)).toBeNull();
      expect(await runSqlFile(e, UP_PATH, owner.role)).toBeNull();
    });
    expect(await kindCheck()).toContain("anchor_boundary");
    const old = await e.admin.query(`SELECT kind FROM erp_stock_import_findings WHERE id = $1`, [id("0a091")]);
    expect(old.rows).toEqual([{ kind: "unknown_item" }]);
  });
});
