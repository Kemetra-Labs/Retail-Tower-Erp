/**
 * RTV-92: `0179_supplier_balance_books_checks` on a real PostgreSQL, on top of every earlier migration with a closed reading
 * already present (the UPGRADE path):
 *   - the answer that was there is unchanged and says nothing about the two facts;
 *   - they are only kept with an answer about the books, by the app role in its own tenant;
 *   - the down drops both columns and nothing else, re-runs, also as a NOSUPERUSER owner, and the up re-applies.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asApp, asMigrationOwner, errorCode, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0179_supplier_balance_books_checks.sql";
const upSql = readFileSync(resolve(DRIZZLE_DIR, UP_NAME), "utf8");
const downSql = readFileSync(resolve(DRIZZLE_DIR, "0179_supplier_balance_books_checks.down.sql"), "utf8");

const TENANT_A = "01790000-0000-7000-8000-00000000a001";
const TENANT_B = "01790000-0000-7000-8000-00000000b001";
const OLD = "01790000-0000-7000-8000-00000000a101";
const OPEN = "01790000-0000-7000-8000-00000000a102";
const REQUESTS = "erpnext_supplier_balance_requests";

let env: PgTestEnv | null = null;

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) return;
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await env.admin.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'bk-a', 'A'), ($2, 'bk-b', 'B')`, [TENANT_A, TENANT_B]);
  await env.admin.query(
    `INSERT INTO ${REQUESTS} (id, tenant_id, status, currency_code, max_rows, expires_at, reported_at, observed_at, report_hash, applied, is_current)
     VALUES ($1, $3, 'completed', 'EGP', 10, now() + interval '5 minutes', now(), now(), repeat('a', 64), true, true),
            ($2, $3, 'open', 'EGP', 10, now() + interval '5 minutes', NULL, NULL, NULL, NULL, false)`,
    [OLD, OPEN, TENANT_A],
  );
  await env.admin.query(`UPDATE ${REQUESTS} SET books_history = 'none', books_fiscal_years = '[]' WHERE id = $1`, [OLD]);
  await env.admin.query(upSql);
  await ensureAppRole(env);
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
});

const answer = (id: string, immutable: boolean | null, check: boolean | null, tenant = TENANT_A): Promise<number | null> =>
  asApp(env!, tenant, async (c) =>
    (await c.query(`UPDATE ${REQUESTS} SET books_immutable_ledger = $2, books_empty_check = $3 WHERE id = $1`, [id, immutable, check])).rowCount,
  );

const columns = async (): Promise<string[]> =>
  (
    await env!.admin.query<{ c: string }>(
      `SELECT column_name AS c FROM information_schema.columns WHERE table_name = $1 AND column_name LIKE 'books_%' ORDER BY 1`,
      [REQUESTS],
    )
  ).rows.map((r) => r.c);
const BEFORE = ["books_fiscal_years", "books_history"];

describe("0179_supplier_balance_books_checks", () => {
  it("leaves an existing answer as it was, without the two facts", async () => {
    if (env === null) return;
    const r = await env.admin.query(`SELECT books_history AS h, books_immutable_ledger AS i, books_empty_check AS e FROM ${REQUESTS} WHERE id = $1`, [OLD]);
    expect(r.rows).toEqual([{ h: "none", i: null, e: null }]);
  });

  it("takes them only with an answer about the books, in its own tenant", async () => {
    if (env === null) return;
    const constraint = `${REQUESTS}_books_checks`;
    await expect(answer(OPEN, false, null)).rejects.toMatchObject({ constraint });
    await expect(answer(OPEN, null, true)).rejects.toMatchObject({ constraint });
    expect(await answer(OLD, false, true)).toBe(1);
    expect(await answer(OLD, null, true)).toBe(1);
    expect(await answer(OLD, true, true, TENANT_B)).toBe(0);
  });

  it("rolls back without refusing, also as a NOSUPERUSER owner, and re-applies", async () => {
    if (env === null) return;
    const owner = { role: "rtv92_checks_migration_owner", tables: [REQUESTS], functions: [] };
    const asOwner = (sql: string): Promise<string | null> =>
      asMigrationOwner(env!, owner, async () => {
        const client = await env!.admin.connect();
        try {
          await client.query(`SET ROLE ${owner.role}`);
          return await errorCode(() => client.query(sql));
        } finally {
          await client.query("ROLLBACK").catch(() => undefined);
          await client.query("RESET ROLE").catch(() => undefined);
          client.release();
        }
      });
    expect(await asOwner(downSql)).toBeNull();
    expect(await columns()).toEqual(BEFORE);
    expect(await asOwner(downSql)).toBeNull();
    expect((await env.admin.query(`SELECT 1 FROM ${REQUESTS}`)).rowCount).toBe(2);
    expect(await asOwner(upSql)).toBeNull();
    expect(await asOwner(upSql)).toBeNull();
    expect(await columns()).toEqual(["books_empty_check", ...BEFORE, "books_immutable_ledger"]);
  });
});
