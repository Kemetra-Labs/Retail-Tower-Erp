/**
 * RTV-92: `0178_posting_closed_reason` on a real PostgreSQL, on top of every earlier migration with posting rows already
 * present (the UPGRADE path):
 *   - the rows that were there carry no reason, except the parts of an opening that was already replaced;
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
const REPLACED = "01780000-0000-7000-8000-00000000a005";
const BATCH_1 = "01780000-0000-7000-8000-00000000a006";
const BATCH_2 = "01780000-0000-7000-8000-00000000a007";
const TABLE = "erpnext_posting_status";
const TABLES = [TABLE, "books_cutover_batches", "books_cutover_parts"];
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
             'pending', NULL),
            ($4, $1, $2, NULL, 'opening_stock', gen_random_uuid(), 'pos-0178', 'replaced', repeat('a', 64),
             'permanently_rejected', 'validation')`,
    [TENANT, STORE, SALE, REPLACED],
  );
  for (const [id, replaces] of [[BATCH_1, null], [BATCH_2, BATCH_1]]) {
    await env.admin.query(
      `INSERT INTO books_cutover_batches (id, tenant_id, cutover_date, currency_code, replaces_batch_id, stock_part_count,
         receivable_count, payable_count, journal_line_count, accountant_name, accountant_signed_on, accountant_file_sha256,
         submitted_by_user_id)
       VALUES ($1, $2, '2026-05-01', 'EGP', $3, 1, 0, 0, 0, 'Accountant', '2026-04-30', repeat('b', 64), $4)`,
      [id, TENANT, replaces, ACTOR],
    );
  }
  // The replaced batch held the row "replaced", the batch in force holds the refused row "opening".
  await env.admin.query(
    `INSERT INTO books_cutover_parts (id, tenant_id, batch_id, kind, store_id, part_index, body, payload_hash, posting_status_id)
     SELECT gen_random_uuid(), $1, CASE external_id WHEN 'replaced' THEN $3::uuid ELSE $4::uuid END, 'opening_stock', $2, 1,
            '{}'::jsonb, repeat('a', 64), id
       FROM erpnext_posting_status WHERE external_id IN ('replaced', 'opening')`,
    [TENANT, STORE, BATCH_1, BATCH_2],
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

const forced = async (): Promise<number> =>
  (await env!.admin.query(`SELECT 1 FROM pg_class WHERE relname = ANY($1) AND relforcerowsecurity`, [TABLES])).rowCount ?? 0;

const reasons = async (): Promise<Record<string, string | null>> => {
  const r = await env!.admin.query<{ external_id: string; closed_reason: string | null }>(`SELECT external_id, closed_reason FROM ${TABLE}`);
  return Object.fromEntries(r.rows.map((row) => [row.external_id, row.closed_reason]));
};

describe("0178_posting_closed_reason", () => {
  it("closes only the part of the replaced opening, leaves the other rows as they were, and validates the CHECK", async () => {
    if (env === null) return;
    expect(await reasons()).toEqual({ opening: null, receipt: null, replaced: "superseded", sale: null, waiting: null });
    expect(await forced()).toBe(3);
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
    await asMigrationOwner(env, { role, tables: TABLES, functions: [] }, async () => {
      await close("sale", "before_books_start");
      expect(await runSqlFile(env!, DOWN, role)).toBe("P0001");
      expect([await columns(), await forced()]).toEqual([1, 3]);

      await close("sale", null);
      await close("opening", "superseded");
      expect(await runSqlFile(env!, DOWN, role)).toBeNull();
      expect(await runSqlFile(env!, DOWN, role)).toBeNull();
      expect([await columns(), await forced()]).toEqual([0, 3]);
      expect((await env!.admin.query(`SELECT 1 FROM ${TABLE}`)).rowCount).toBe(5);

      expect(await runSqlFile(env!, UP, role)).toBeNull();
      expect(await runSqlFile(env!, UP, role)).toBeNull();
      expect([await columns(), await forced()]).toEqual([1, 3]);
      // The up closes the replaced part again, also for an owner that row-level security would otherwise stop.
      expect(await reasons()).toEqual({ opening: null, receipt: null, replaced: "superseded", sale: null, waiting: null });
    });
  });
});
