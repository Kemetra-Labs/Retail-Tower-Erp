/**
 * RTV-87: `0188_supplier_balance_books` on a real PostgreSQL, on top of every earlier migration with a closed reading
 * already present (the UPGRADE path):
 *   - the reading that was there is unchanged and carries no answer;
 *   - an answer is whole, only on a reported request, `none` or `present`, with a list of years;
 *   - the app role writes and reads it under the policies of 0165, in its own tenant only;
 *   - the down drops both columns and nothing else, re-runs, also as a NOSUPERUSER owner, and the up re-applies.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asApp, asMigrationOwner, errorCode, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0188_supplier_balance_books.sql";
const upSql = readFileSync(resolve(DRIZZLE_DIR, UP_NAME), "utf8");
const downSql = readFileSync(resolve(DRIZZLE_DIR, "0188_supplier_balance_books.down.sql"), "utf8");

const TENANT_A = "01880000-0000-7000-8000-00000000a001";
const TENANT_B = "01880000-0000-7000-8000-00000000b001";
const OLD = "01880000-0000-7000-8000-00000000a101";
const OPEN = "01880000-0000-7000-8000-00000000a102";
const REQUESTS = "erpnext_supplier_balance_requests";
const YEARS = JSON.stringify([{ startDate: "2027-01-01", endDate: "2027-12-31" }]);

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
  await env.admin.query(upSql);
  await ensureAppRole(env);
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
});

const answer = (id: string, history: string | null, years: string | null, tenant = TENANT_A): Promise<number | null> =>
  asApp(env!, tenant, async (c) =>
    (await c.query(`UPDATE ${REQUESTS} SET books_history = $2, books_fiscal_years = $3::jsonb WHERE id = $1`, [id, history, years])).rowCount,
  );

const columns = async (): Promise<number> =>
  (
    await env!.admin.query(`SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name LIKE 'books_%'`, [REQUESTS])
  ).rowCount ?? 0;

describe("0188_supplier_balance_books", () => {
  it("leaves an existing reading as it was, without an answer", async () => {
    if (env === null) return;
    const r = await env.admin.query(`SELECT status, is_current, books_history, books_fiscal_years FROM ${REQUESTS} WHERE id = $1`, [OLD]);
    expect(r.rows).toEqual([{ status: "completed", is_current: true, books_history: null, books_fiscal_years: null }]);
  });

  it("takes only a whole answer, on a reported request, in its own tenant", async () => {
    if (env === null) return;
    const constraint = `${REQUESTS}_books`;
    for (const [id, history, years] of [
      [OLD, "none", null],
      [OLD, null, "[]"],
      [OLD, "unknown", "[]"],
      [OLD, "none", "{}"],
      [OPEN, "none", "[]"],
    ] as const) {
      await expect(answer(id, history, years)).rejects.toMatchObject({ constraint });
    }
    expect(await answer(OLD, "present", "[]")).toBe(1);
    expect(await answer(OLD, "none", YEARS)).toBe(1);
    expect(await answer(OLD, "none", YEARS, TENANT_B)).toBe(0);
  });

  it("rolls back without refusing, also as a NOSUPERUSER owner, and re-applies", async () => {
    if (env === null) return;
    const owner = { role: "rtv87_migration_owner", tables: [REQUESTS], functions: [] };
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
    await env.admin.query(`UPDATE ${REQUESTS} SET books_history = 'none', books_fiscal_years = $2::jsonb WHERE id = $1`, [OLD, YEARS]);
    expect(await asOwner(downSql)).toBeNull();
    expect(await columns()).toBe(0);
    expect(await asOwner(downSql)).toBeNull();
    expect((await env.admin.query(`SELECT 1 FROM ${REQUESTS}`)).rowCount).toBe(2);
    expect(await asOwner(upSql)).toBeNull();
    expect(await asOwner(upSql)).toBeNull();
    expect(await columns()).toBe(2);
  });
});
