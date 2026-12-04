/**
 * RT-1702: `0158_books_cutover` + `0159_opening_posting_unique_idx` migration test.
 *
 * Validates `packages/db/drizzle/0158_books_cutover.sql` (+ `.down.sql`) and `0159_opening_posting_unique_idx.sql`
 * (+ `.down.sql`) on a real PostgreSQL, applied on top of every earlier migration with tenants, a store, a user and an
 * existing purchase posting row already present (the UPGRADE path):
 *   - both tables are FORCE RLS with exactly SELECT and INSERT policies (append-only);
 *   - the batch chain: one first batch per tenant, one replacement per batch, same-tenant references;
 *   - a part's shape: a stock part has a store and an index, the ledger neither; its posting row is the same tenant's;
 *   - erpnext_posting_status accepts the two opening kinds, a null store only for the ledger, and one opening row per
 *     (tenant, external_id) (0159); existing rows still validate;
 *   - RLS as the NOBYPASSRLS app role: own tenant only, an empty GUC sees nothing (no 22P02), no update or delete;
 *   - the down refuses while a batch or an opening posting row exists (also as a NOSUPERUSER owner under FORCE RLS),
 *     otherwise drops both tables and restores the old CHECKs; the up re-applies cleanly.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { expectSingleConcurrentStatement } from "../_helpers/concurrent-index-migration";
import { applyMigrationsBefore, asApp, asMigrationOwner, errorCode } from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0158_books_cutover.sql";
const DOWN_PATH = resolve(DRIZZLE_DIR, "0158_books_cutover.down.sql");
const IDX_UP_PATH = resolve(DRIZZLE_DIR, "0159_opening_posting_unique_idx.sql");
const IDX_DOWN_PATH = resolve(DRIZZLE_DIR, "0159_opening_posting_unique_idx.down.sql");

const id = (n: string): string => `17020000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const STORE_A = id("0a101");
const STORE_B = id("0b101");
const ACTOR = id("0c001");
const EXISTING = id("0e001");
const TABLES = ["books_cutover_batches", "books_cutover_parts"] as const;

let env: PgTestEnv | null = null;
let dockerSkipReason: string | null = null;
let upSql = "";
let downSql = "";
let idxUpSql = "";
let idxDownSql = "";
let seq = 0;

const skip = (): boolean => dockerSkipReason !== null && process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1";

function guard(): PgTestEnv {
  if (!env) throw new Error(`Docker unavailable: ${dockerSkipReason}`);
  return env;
}

const nextId = (): string => `17020000-0000-7000-8000-00000001${String((seq += 1)).padStart(4, "0")}`;

async function seedBefore(pgEnv: PgTestEnv): Promise<void> {
  const a = pgEnv.admin;
  await a.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'bc-a', 'BC A', 'EGP'), ($2, 'bc-b', 'BC B', 'EGP')`,
    [TENANT_A, TENANT_B],
  );
  await a.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $3, 'a1', 'A1'), ($2, $4, 'b1', 'B1')`, [
    STORE_A,
    STORE_B,
    TENANT_A,
    TENANT_B,
  ]);
  await a.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'bc-actor@fixture.invalid', NULL)`, [ACTOR]);
  // An existing (pre-0158) purchase payment with no store: the swapped CHECKs must validate over it.
  await a.query(
    `INSERT INTO erpnext_posting_status (id, tenant_id, store_id, kind, source_ref_id, source_system, external_id,
                                         payload_hash, status)
     VALUES ($1, $2, NULL, 'supplier_payment', gen_random_uuid(), 'retail-tower', $3, repeat('a', 64), 'pending')`,
    [EXISTING, TENANT_A, `supplier_payment:${EXISTING}`],
  );
}

type Q = { query: (sql: string, params?: unknown[]) => Promise<unknown> };

function insertBatch(c: Q, o: { id?: string; tenant?: string; replaces?: string | null } = {}): Promise<unknown> {
  return c.query(
    `INSERT INTO books_cutover_batches (id, tenant_id, cutover_date, currency_code, replaces_batch_id, stock_part_count,
       receivable_count, payable_count, journal_line_count, accountant_name, accountant_signed_on, accountant_file_sha256,
       submitted_by_user_id)
     VALUES ($1, $2, '2026-05-01', 'EGP', $3, 1, 0, 0, 0, 'Accountant', '2026-04-30', repeat('b', 64), $4)`,
    [o.id ?? nextId(), o.tenant ?? TENANT_A, o.replaces ?? null, ACTOR],
  );
}

function insertPosting(o: { id?: string; tenant?: string; store?: string | null; kind?: string; external?: string } = {}): Promise<unknown> {
  const pid = o.id ?? nextId();
  return guard().admin.query(
    `INSERT INTO erpnext_posting_status (id, tenant_id, store_id, kind, source_ref_id, source_system, external_id,
                                         payload_hash, status)
     VALUES ($1, $2, $3, $4, gen_random_uuid(), 'retail-tower', $5, repeat('c', 64), 'pending')`,
    [pid, o.tenant ?? TENANT_A, o.store === undefined ? STORE_A : o.store, o.kind ?? "opening_stock", o.external ?? `opening_stock:${pid}`],
  );
}

function insertPart(
  c: Q,
  o: { batch: string; posting: string; tenant?: string; kind?: string; store?: string | null; index?: number | null },
): Promise<unknown> {
  return c.query(
    `INSERT INTO books_cutover_parts (id, tenant_id, batch_id, kind, store_id, part_index, body, payload_hash,
                                      posting_status_id)
     VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb, repeat('c', 64), $7)`,
    [
      nextId(),
      o.tenant ?? TENANT_A,
      o.batch,
      o.kind ?? "opening_stock",
      o.store === undefined ? STORE_A : o.store,
      o.index === undefined ? 1 : o.index,
      o.posting,
    ],
  );
}

async function cleanup(): Promise<void> {
  const a = guard().admin;
  if ((await a.query(`SELECT to_regclass('books_cutover_parts') AS t`)).rows[0].t !== null) {
    await a.query(`DELETE FROM books_cutover_parts`);
    await a.query(`DELETE FROM books_cutover_batches WHERE replaces_batch_id IS NOT NULL`);
    await a.query(`DELETE FROM books_cutover_batches`);
  }
  await a.query(`DELETE FROM erpnext_posting_status WHERE id <> $1`, [EXISTING]);
}

/** Run the down on its own connection (it has its own BEGIN, so a refusal leaves that session aborted). */
async function runDown(): Promise<string | null> {
  const client = await guard().admin.connect();
  try {
    return await errorCode(() => client.query(downSql));
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

const expectCode = (work: Promise<unknown>, code: string): Promise<void> => expect(work).rejects.toMatchObject({ code });

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err: unknown) {
    dockerSkipReason = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      // eslint-disable-next-line no-console
      console.warn(`\n[0158-books-cutover.spec] Docker NOT AVAILABLE, skipping. Reason: ${dockerSkipReason}\n`);
      return;
    }
    throw new Error(`Container start failed: ${dockerSkipReason}`);
  }
  // Outside the Docker catch: a migration or fixture failure is a test failure, never a skip.
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await seedBefore(env);
  upSql = readFileSync(resolve(DRIZZLE_DIR, UP_NAME), "utf8");
  downSql = readFileSync(DOWN_PATH, "utf8");
  idxUpSql = readFileSync(IDX_UP_PATH, "utf8");
  idxDownSql = readFileSync(IDX_DOWN_PATH, "utf8");
  await env.admin.query(upSql);
  await env.admin.query(idxUpSql);
  // Re-grant AFTER 0158: ensureAppRole's GRANT ON ALL TABLES only covers tables that exist at grant time.
  await ensureAppRole(env);
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  if (skip() || !env) return;
  await cleanup();
});

describe("0158: files and objects", () => {
  it("0159 up and down are each one CONCURRENTLY statement", () => {
    expectSingleConcurrentStatement(IDX_UP_PATH);
    expectSingleConcurrentStatement(IDX_DOWN_PATH);
  });

  it("both tables are RLS enabled + forced with exactly SELECT and INSERT policies; the CHECKs and 0159 are valid", async () => {
    if (skip()) return;
    const a = guard().admin;
    for (const t of TABLES) {
      const r = await a.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, [t]);
      expect({ t, ...r.rows[0] }).toEqual({ t, relrowsecurity: true, relforcerowsecurity: true });
      const pol = await a.query<{ cmd: string }>(`SELECT cmd FROM pg_policies WHERE tablename = $1`, [t]);
      expect({ t, cmds: [...new Set(pol.rows.map((p) => p.cmd))].sort() }).toEqual({ t, cmds: ["INSERT", "SELECT"] });
    }
    const r = await a.query<{ convalidated: boolean }>(
      `SELECT convalidated FROM pg_constraint
        WHERE conname IN ('erpnext_posting_status_kind_valid', 'erpnext_posting_status_count_shape',
                          'erpnext_posting_status_store_required')`,
    );
    expect(r.rows).toEqual([{ convalidated: true }, { convalidated: true }, { convalidated: true }]);
    const idx = await a.query(
      `SELECT i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relname = 'UQ_idx_erpnext_posting_status_opening'`,
    );
    expect(idx.rows).toEqual([{ indisvalid: true }]);
  });
});

describe("0158: constraints", () => {
  it("the chain: one first batch per tenant, one replacement per batch, a same-tenant predecessor", async () => {
    if (skip()) return;
    const a = guard().admin;
    const first = nextId();
    await insertBatch(a, { id: first });
    await expectCode(insertBatch(a), "23505");
    await insertBatch(a, { tenant: TENANT_B });
    const second = nextId();
    await insertBatch(a, { id: second, replaces: first });
    await expectCode(insertBatch(a, { replaces: first }), "23505");
    await expectCode(insertBatch(a, { tenant: TENANT_B, replaces: second }), "23503");
  });

  it("a part: stock has a store and an index, the ledger neither; its posting row and store are the same tenant's", async () => {
    if (skip()) return;
    const a = guard().admin;
    const batch = nextId();
    await insertBatch(a, { id: batch });
    const stock = nextId();
    const ledger = nextId();
    await insertPosting({ id: stock });
    await insertPosting({ id: ledger, kind: "opening_ledger", store: null, external: `opening_ledger:${batch}` });
    await expectCode(insertPart(a, { batch, posting: stock, store: null }), "23514");
    await expectCode(insertPart(a, { batch, posting: stock, index: null }), "23514");
    await expectCode(insertPart(a, { batch, posting: ledger, kind: "opening_ledger" }), "23514");
    await expectCode(insertPart(a, { batch, posting: stock, store: STORE_B }), "23503");
    await insertPart(a, { batch, posting: stock });
    await insertPart(a, { batch, posting: ledger, kind: "opening_ledger", store: null, index: null });
    await expectCode(insertPart(a, { batch, posting: stock }), "23505");
  });

  it("erpnext_posting_status: the opening kinds, a null store only for the ledger, one row per key (0159)", async () => {
    if (skip()) return;
    await expectCode(insertPosting({ store: null }), "23514");
    const key = `opening_stock:${nextId()}`;
    await insertPosting({ external: key });
    await expectCode(insertPosting({ external: key }), "23505");
    await insertPosting({ tenant: TENANT_B, store: STORE_B, external: key });
  });
});

describe("0158: tenant isolation under FORCE RLS as the app role", () => {
  it("reads only the own tenant, an empty GUC reads nothing; writes land only in the own tenant; nothing changes", async () => {
    if (skip()) return;
    await insertBatch(guard().admin);
    await insertBatch(guard().admin, { tenant: TENANT_B });
    const count = (tenant: string | null): Promise<number> =>
      asApp(guard(), tenant, async (c) => (await c.query(`SELECT 1 FROM books_cutover_batches`)).rowCount ?? 0);
    expect([await count(TENANT_A), await count(TENANT_B), await count(null), await count("")]).toEqual([1, 1, 0, 0]);
    await expectCode(asApp(guard(), TENANT_A, (c) => insertBatch(c, { tenant: TENANT_B })), "42501");
    const upd = await asApp(guard(), TENANT_A, (c) => c.query(`UPDATE books_cutover_batches SET currency_code = 'USD'`));
    const del = await asApp(guard(), TENANT_A, (c) => c.query(`DELETE FROM books_cutover_batches`));
    expect([upd.rowCount, del.rowCount]).toEqual([0, 0]);
  });
});

describe("0158: down and up again", () => {
  it("the down refuses while a batch or an opening posting row exists (P0001)", async () => {
    if (skip()) return;
    await insertBatch(guard().admin);
    expect(await runDown()).toBe("P0001");
    await cleanup();
    await insertPosting({ kind: "opening_ledger", store: null, external: `opening_ledger:${nextId()}` });
    expect(await runDown()).toBe("P0001");
    expect((await guard().admin.query(`SELECT to_regclass('books_cutover_batches') AS t`)).rows[0]).toEqual({
      t: "books_cutover_batches",
    });
  });

  it("the down refuses as a NOSUPERUSER owner under FORCE RLS too (a bare count would see no rows)", async () => {
    if (skip()) return;
    await insertBatch(guard().admin, { tenant: TENANT_B });
    const e = guard();
    const owner = { role: "rt1702_migration_owner", tables: [...TABLES, "tenants", "erpnext_posting_status"], functions: [] };
    const code = await asMigrationOwner(e, owner, async () => {
      const client = await e.admin.connect();
      try {
        await client.query(`SET ROLE ${owner.role}`);
        return await errorCode(() => client.query(downSql));
      } finally {
        await client.query("ROLLBACK").catch(() => undefined);
        await client.query("RESET ROLE").catch(() => undefined);
        client.release();
      }
    });
    expect(code).toBe("P0001");
  });

  it("with no opening row the down drops both tables and restores the old CHECKs; it re-runs; the up re-applies", async () => {
    if (skip()) return;
    const a = guard().admin;
    await a.query(idxDownSql);
    await a.query(downSql);
    expect((await a.query(`SELECT to_regclass('books_cutover_batches') AS t`)).rows[0]).toEqual({ t: null });
    await expectCode(insertPosting({ kind: "opening_stock" }), "23514");
    expect(await errorCode(() => a.query(downSql))).toBeNull();
    expect(await errorCode(() => a.query(upSql))).toBeNull();
    expect(await errorCode(() => a.query(idxUpSql))).toBeNull();
    await ensureAppRole(guard());
    const back = await a.query(`SELECT relforcerowsecurity FROM pg_class WHERE relname = 'books_cutover_parts'`);
    expect(back.rows[0]).toEqual({ relforcerowsecurity: true });
  });
});
