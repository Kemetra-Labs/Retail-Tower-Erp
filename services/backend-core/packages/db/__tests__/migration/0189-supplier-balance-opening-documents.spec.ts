/**
 * RTV-90: `0189_supplier_balance_opening_documents` on a real PostgreSQL, on top of every earlier migration with a closed reading
 * already present (the UPGRADE path):
 *   - the reading that was there is unchanged and carries no answer;
 *   - an answer is a list, an empty one included, and only on a reported request;
 *   - the app role writes and reads it under the policies of 0165, in its own tenant only;
 *   - the down drops the column and nothing else, re-runs, also as a NOSUPERUSER owner, and the up re-applies.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asApp, asMigrationOwner, errorCode, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0189_supplier_balance_opening_documents.sql";
const upSql = readFileSync(resolve(DRIZZLE_DIR, UP_NAME), "utf8");
const downSql = readFileSync(resolve(DRIZZLE_DIR, "0189_supplier_balance_opening_documents.down.sql"), "utf8");

const TENANT_A = "01890000-0000-7000-8000-00000000a001";
const TENANT_B = "01890000-0000-7000-8000-00000000b001";
const OLD = "01890000-0000-7000-8000-00000000a101";
const OPEN = "01890000-0000-7000-8000-00000000a102";
const REQUESTS = "erpnext_supplier_balance_requests";
const DOCUMENTS = JSON.stringify([
  { externalId: `opening_stock:${OLD}`, doctype: "Stock Reconciliation", name: "MAT-RECO-1", state: "submitted" },
]);

let env: PgTestEnv | null = null;

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) return;
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await env.admin.query(`INSERT INTO tenants (id, slug, name) VALUES ($1, 'od-a', 'A'), ($2, 'od-b', 'B')`, [TENANT_A, TENANT_B]);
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

const answer = (id: string, documents: string | null, tenant = TENANT_A): Promise<number | null> =>
  asApp(env!, tenant, async (c) =>
    (await c.query(`UPDATE ${REQUESTS} SET opening_documents = $2::jsonb WHERE id = $1`, [id, documents])).rowCount,
  );

const columns = async (): Promise<number> =>
  (
    await env!.admin.query(`SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = 'opening_documents'`, [REQUESTS])
  ).rowCount ?? 0;

describe("0189_supplier_balance_opening_documents", () => {
  it("leaves an existing reading as it was, without an answer", async () => {
    if (env === null) return;
    const r = await env.admin.query(`SELECT status, is_current, opening_documents FROM ${REQUESTS} WHERE id = $1`, [OLD]);
    expect(r.rows).toEqual([{ status: "completed", is_current: true, opening_documents: null }]);
  });

  it("takes only a list, on a reported request, in its own tenant", async () => {
    if (env === null) return;
    const constraint = `${REQUESTS}_opening_documents`;
    for (const [id, documents] of [
      [OLD, "{}"],
      [OLD, "null"],
      [OPEN, "[]"],
    ] as const) {
      await expect(answer(id, documents)).rejects.toMatchObject({ constraint });
    }
    expect(await answer(OLD, "[]")).toBe(1);
    expect(await answer(OLD, DOCUMENTS)).toBe(1);
    expect(await answer(OLD, DOCUMENTS, TENANT_B)).toBe(0);
  });

  it("rolls back without refusing, also as a NOSUPERUSER owner, and re-applies", async () => {
    if (env === null) return;
    const owner = { role: "rtv90_migration_owner", tables: [REQUESTS], functions: [] };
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
    await env.admin.query(`UPDATE ${REQUESTS} SET opening_documents = $2::jsonb WHERE id = $1`, [OLD, DOCUMENTS]);
    expect(await asOwner(downSql)).toBeNull();
    expect(await columns()).toBe(0);
    expect(await asOwner(downSql)).toBeNull();
    expect((await env.admin.query(`SELECT 1 FROM ${REQUESTS}`)).rowCount).toBe(2);
    expect(await asOwner(upSql)).toBeNull();
    expect(await asOwner(upSql)).toBeNull();
    expect(await columns()).toBe(1);
  });
});
