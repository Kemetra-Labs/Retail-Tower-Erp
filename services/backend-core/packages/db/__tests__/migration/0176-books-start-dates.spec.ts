/**
 * RTV-81: `0176_books_start_dates` migration test, on a real PostgreSQL with every earlier migration and two tenants
 * already present (the UPGRADE path):
 *   - the table is FORCE RLS with exactly SELECT and INSERT policies (append-only);
 *   - the chain: one first date per tenant, one replacement per record, never itself, a same-tenant predecessor;
 *   - RLS as the NOBYPASSRLS app role: own tenant only, an empty GUC sees nothing (no 22P02), no update or delete;
 *   - the down refuses while a date exists (also as a NOSUPERUSER owner under FORCE RLS), otherwise drops the table;
 *     both files re-run cleanly.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asApp, asMigrationOwner, errorCode } from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0176_books_start_dates.sql";
const upSql = readFileSync(resolve(DRIZZLE_DIR, UP_NAME), "utf8");
const downSql = readFileSync(resolve(DRIZZLE_DIR, "0176_books_start_dates.down.sql"), "utf8");

const id = (n: string): string => `81000000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const ACTOR = id("0c001");

let env: PgTestEnv | null = null;
let dockerSkipReason: string | null = null;
let seq = 0;

const skip = (): boolean => dockerSkipReason !== null && process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1";
const nextId = (): string => `81000000-0000-7000-8000-00000001${String((seq += 1)).padStart(4, "0")}`;

function guard(): PgTestEnv {
  if (!env) throw new Error(`Docker unavailable: ${dockerSkipReason}`);
  return env;
}

type Q = { query: (sql: string, params?: unknown[]) => Promise<unknown> };

function insertStart(c: Q, o: { id?: string; tenant?: string; replaces?: string } = {}): Promise<unknown> {
  return c.query(
    `INSERT INTO books_start_dates (id, tenant_id, start_date, replaces_id, recorded_by_user_id)
     VALUES ($1, $2, '2027-02-01', $3, $4)`,
    [o.id ?? nextId(), o.tenant ?? TENANT_A, o.replaces ?? null, ACTOR],
  );
}

const expectCode = (work: Promise<unknown>, code: string): Promise<void> => expect(work).rejects.toMatchObject({ code });

const tableName = async (): Promise<string | null> =>
  (await guard().admin.query<{ t: string | null }>(`SELECT to_regclass('books_start_dates')::text AS t`)).rows[0]!.t;

/** Run the down on its own connection (it has its own BEGIN, so a refusal leaves that session aborted). */
async function runDown(role?: string): Promise<string | null> {
  const client = await guard().admin.connect();
  try {
    if (role !== undefined) await client.query(`SET ROLE ${role}`);
    return await errorCode(() => client.query(downSql));
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.query("RESET ROLE").catch(() => undefined);
    client.release();
  }
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err: unknown) {
    dockerSkipReason = err instanceof Error ? err.message : String(err);
    if (skip()) return;
    throw new Error(`Container start failed: ${dockerSkipReason}`);
  }
  // Outside the Docker catch: a migration or fixture failure is a test failure, never a skip.
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await env.admin.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'bs-a', 'BS A', 'EGP'), ($2, 'bs-b', 'BS B', 'EGP')`,
    [TENANT_A, TENANT_B],
  );
  await env.admin.query(upSql);
  // Re-grant AFTER 0176: ensureAppRole's GRANT ON ALL TABLES only covers tables that exist at grant time.
  await ensureAppRole(env);
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  if (skip() || !env || (await tableName()) === null) return;
  // One statement: the self reference is checked at its end.
  await guard().admin.query(`TRUNCATE books_start_dates`);
});

describe("0176 books_start_dates", () => {
  it("is RLS enabled and forced with only SELECT and INSERT policies", async () => {
    if (skip()) return;
    const a = guard().admin;
    const r = await a.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'books_start_dates'`);
    expect(r.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    const pol = await a.query<{ cmd: string }>(`SELECT cmd FROM pg_policies WHERE tablename = 'books_start_dates' ORDER BY cmd`);
    expect(pol.rows.map((p) => p.cmd)).toEqual(["INSERT", "SELECT", "SELECT"]);
  });

  it("keeps one linear chain per tenant", async () => {
    if (skip()) return;
    const a = guard().admin;
    const first = nextId();
    await insertStart(a, { id: first });
    await expectCode(insertStart(a), "23505");
    await insertStart(a, { tenant: TENANT_B });
    const second = nextId();
    await insertStart(a, { id: second, replaces: first });
    await expectCode(insertStart(a, { replaces: first }), "23505");
    await expectCode(insertStart(a, { tenant: TENANT_B, replaces: second }), "23503");
    const own = nextId();
    await expectCode(insertStart(a, { id: own, replaces: own }), "23514");
  });

  it("as the app role reads and writes only the own tenant, and changes nothing", async () => {
    if (skip()) return;
    await insertStart(guard().admin);
    await insertStart(guard().admin, { tenant: TENANT_B });
    const count = (tenant: string | null): Promise<number> =>
      asApp(guard(), tenant, async (c) => (await c.query(`SELECT 1 FROM books_start_dates`)).rowCount ?? 0);
    expect([await count(TENANT_A), await count(TENANT_B), await count(null), await count("")]).toEqual([1, 1, 0, 0]);
    await expectCode(asApp(guard(), TENANT_A, (c) => insertStart(c, { tenant: TENANT_B })), "42501");
    const upd = await asApp(guard(), TENANT_A, (c) => c.query(`UPDATE books_start_dates SET start_date = '2027-03-01'`));
    const del = await asApp(guard(), TENANT_A, (c) => c.query(`DELETE FROM books_start_dates`));
    expect([upd.rowCount, del.rowCount]).toEqual([0, 0]);
  });

  it("the down refuses while a date exists, as a superuser and as a plain owner under FORCE RLS", async () => {
    if (skip()) return;
    await insertStart(guard().admin, { tenant: TENANT_B });
    expect(await runDown()).toBe("P0001");
    const owner = { role: "rtv81_migration_owner", tables: ["books_start_dates", "tenants"], functions: [] };
    expect(await asMigrationOwner(guard(), owner, () => runDown(owner.role))).toBe("P0001");
    expect(await tableName()).toBe("books_start_dates");
  });

  it("with no date the down drops the table; both files re-run", async () => {
    if (skip()) return;
    expect(await runDown()).toBeNull();
    expect(await tableName()).toBeNull();
    expect(await runDown()).toBeNull();
    expect(await errorCode(() => guard().admin.query(upSql))).toBeNull();
    expect(await errorCode(() => guard().admin.query(upSql))).toBeNull();
    expect(await tableName()).toBe("books_start_dates");
  });
});
