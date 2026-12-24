/**
 * RTV-92: `0178_posting_closed_reason` on a real PostgreSQL, on top of every earlier migration with posting rows already
 * present (the UPGRADE path):
 *   - the rows that were there are unchanged and carry no reason;
 *   - a reason is accepted only on a refused row, and only the one that fits its kind; never on a purchase;
 *   - the down is refused while a row is closed as history, also as a NOSUPERUSER owner under FORCE row-level security,
 *     and leaves the table as it was; otherwise it drops the column and nothing else, re-runs, and the up re-applies.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asMigrationOwner, inRolledBackTx, runSqlFile, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0178_posting_closed_reason.sql";
const UP = resolve(DRIZZLE_DIR, UP_NAME);
const DOWN = resolve(DRIZZLE_DIR, "0178_posting_closed_reason.down.sql");

const TENANT = "01780000-0000-7000-8000-00000000a001";
const STORE = "01780000-0000-7000-8000-00000000a002";
const ACTOR = "01780000-0000-7000-8000-00000000a003";
const SALE = "01780000-0000-7000-8000-00000000a004";
const TABLE = "erpnext_posting_status";
const CHECK = { code: "23514", constraint: `${TABLE}_closed_reason` };

let env: PgTestEnv | null = null;

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) return;
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await env.admin.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'cr-a', 'A')`, [TENANT]);
  await env.admin.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $2, 'A', 'A')`, [STORE, TENANT]);
  await env.admin.query(
    `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date, source_system,
                        external_id, payload_hash, created_by)
     VALUES ($1, $2, $3, 'EGP', 10, now(), current_date, 'pos-0178', 'sale', repeat('c', 64), $4)`,
    [SALE, TENANT, STORE, ACTOR],
  );
  await env.admin.query(
    `INSERT INTO ${TABLE} (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash,
                           status, rejection_category)
     VALUES (gen_random_uuid(), $1, $2, $3::uuid, 'sale_post', $3::uuid, 'pos-0178', 'sale', repeat('a', 64),
             'permanently_rejected', 'validation'),
            (gen_random_uuid(), $1, $2, NULL, 'opening_stock', gen_random_uuid(), 'pos-0178', 'opening', repeat('a', 64),
             'permanently_rejected', 'validation'),
            (gen_random_uuid(), $1, $2, NULL, 'purchase_receipt', gen_random_uuid(), 'pos-0178', 'receipt', repeat('a', 64),
             'permanently_rejected', 'validation'),
            (gen_random_uuid(), $1, $2, NULL, 'transfer_dispatch', gen_random_uuid(), 'pos-0178', 'waiting', repeat('a', 64),
             'pending', NULL)`,
    [TENANT, STORE, SALE],
  );
  expect(await runSqlFile(env, UP)).toBeNull();
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
});

const close = (externalId: string, reason: string | null): Promise<unknown> =>
  env!.admin.query(`UPDATE ${TABLE} SET closed_reason = $2 WHERE external_id = $1`, [externalId, reason]);

const columns = async (): Promise<number> =>
  (await env!.admin.query(`SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = 'closed_reason'`, [TABLE]))
    .rowCount ?? 0;

const forced = async (): Promise<boolean> =>
  (await env!.admin.query<{ f: boolean }>(`SELECT relforcerowsecurity AS f FROM pg_class WHERE relname = $1`, [TABLE])).rows[0]!.f;

describe("0178_posting_closed_reason", () => {
  it("leaves the existing rows as they were, without a reason, and validates the CHECK", async () => {
    if (env === null) return;
    const rows = await env.admin.query(`SELECT status, closed_reason FROM ${TABLE} ORDER BY external_id`);
    expect(rows.rows).toEqual([
      { status: "permanently_rejected", closed_reason: null },
      { status: "permanently_rejected", closed_reason: null },
      { status: "permanently_rejected", closed_reason: null },
      { status: "pending", closed_reason: null },
    ]);
    const check = await env.admin.query(`SELECT convalidated FROM pg_constraint WHERE conname = $1`, [CHECK.constraint]);
    expect(check.rows).toEqual([{ convalidated: true }]);
  });

  it.each([
    ["sale", "before_books_start", true],
    ["sale", "return_of_older_sale", true],
    ["sale", "superseded", false],
    ["sale", "other", false],
    ["opening", "superseded", true],
    ["opening", "before_books_start", false],
    ["receipt", "before_books_start", false],
    ["receipt", "superseded", false],
    ["waiting", "before_books_start", false],
  ])("%s closed as %s is accepted: %s", async (row, reason, accepted) => {
    if (env === null) return;
    await inRolledBackTx(env.admin, async (c) => {
      const run = c.query(`UPDATE ${TABLE} SET closed_reason = $2 WHERE external_id = $1`, [row, reason]);
      if (accepted) expect((await run).rowCount).toBe(1);
      else await expect(run).rejects.toMatchObject(CHECK);
    });
  });

  it("rolls back unless a row is closed as history, as a NOSUPERUSER owner, and re-applies", async () => {
    if (env === null) return;
    const role = "rtv92_migration_owner";
    await asMigrationOwner(env, { role, tables: [TABLE], functions: [] }, async () => {
      await close("sale", "before_books_start");
      expect(await runSqlFile(env!, DOWN, role)).toBe("P0001");
      expect([await columns(), await forced()]).toEqual([1, true]);

      await close("sale", null);
      await close("opening", "superseded");
      expect(await runSqlFile(env!, DOWN, role)).toBeNull();
      expect(await runSqlFile(env!, DOWN, role)).toBeNull();
      expect([await columns(), await forced()]).toEqual([0, true]);
      expect((await env!.admin.query(`SELECT 1 FROM ${TABLE}`)).rowCount).toBe(4);

      expect(await runSqlFile(env!, UP, role)).toBeNull();
      expect(await runSqlFile(env!, UP, role)).toBeNull();
      expect(await columns()).toBe(1);
    });
  });
});
