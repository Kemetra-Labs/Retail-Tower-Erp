/**
 * RTV-147: `0192_erpnext_item_setup` migration test, on a real PostgreSQL, applied on top of every earlier migration with
 * tenants, a product and a link already present (the UPGRADE path):
 *   - the three tables are FORCE RLS with exactly the planned policies;
 *   - the setting `create` holds its approver, and only a platform admin's transaction may write it;
 *   - a request: one open per tenant, an approver exactly for `create`, a report whole or absent;
 *   - a product state: a reason exactly when held, an answer whole or absent, a product of the same tenant;
 *   - RLS as the NOBYPASSRLS app role: own tenant only, an empty GUC sees nothing, no foreign write;
 *   - the down refuses while a created link or a create request exists (also as a NOSUPERUSER owner under FORCE RLS),
 *     otherwise drops everything, re-runs, and the up re-applies.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { PoolClient } from "pg";

import { applyMigrationsBefore, asApp, asMigrationOwner, errorCode, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0192_erpnext_item_setup.sql";
const upSql = readFileSync(resolve(DRIZZLE_DIR, UP_NAME), "utf8");
const downSql = readFileSync(resolve(DRIZZLE_DIR, "0192_erpnext_item_setup.down.sql"), "utf8");

const id = (n: string): string => `01920000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const PRODUCT_A = id("0a101");
const ACTOR = id("0c001");
const SETTINGS = "erpnext_item_setup_settings";
const REQUESTS = "erpnext_item_setup_requests";
const PRODUCTS = "erpnext_item_setup_products";
const POLICIES: Readonly<Record<string, readonly string[]>> = {
  [SETTINGS]: ["INSERT", "SELECT", "UPDATE"],
  [REQUESTS]: ["DELETE", "INSERT", "SELECT", "UPDATE"],
  [PRODUCTS]: ["INSERT", "SELECT", "UPDATE"],
};
const TABLES = Object.keys(POLICIES);

let env: PgTestEnv | null = null;
const guard = (): PgTestEnv => env!;
const skip = (): boolean => env === null;

type Q = { query: (sql: string, params?: unknown[]) => Promise<unknown> };

const insertSetting = (c: Q, mode: string, approved = mode === "create", tenant = TENANT_A): Promise<unknown> =>
  c.query(`INSERT INTO ${SETTINGS} (tenant_id, mode, changed_by, approved_by, approved_at) VALUES ($1, $2, $3, $4, $5)`, [
    tenant,
    mode,
    ACTOR,
    approved ? ACTOR : null,
    approved ? new Date() : null,
  ]);

interface RequestOver {
  readonly tenant?: string;
  readonly kind?: string;
  readonly approved?: boolean;
  readonly status?: string;
  readonly reported?: boolean;
  readonly failure?: string | null;
  readonly lines?: unknown;
}
function insertRequest(c: Q, o: RequestOver = {}): Promise<unknown> {
  const kind = o.kind ?? "look";
  const status = o.status ?? "open";
  const reported = o.reported ?? (status === "completed" || status === "failed");
  return c.query(
    `INSERT INTO ${REQUESTS} (id, tenant_id, kind, status, lines, approved_by, expires_at, reported_at, observed_at, failure_code, report_hash)
     VALUES (gen_random_uuid(), $1, $2, $3, $4::jsonb, $5, now() + interval '10 minutes', $6::timestamptz, $6::timestamptz, $7, $8)`,
    [
      o.tenant ?? TENANT_A,
      kind,
      status,
      JSON.stringify(o.lines ?? [{ productRef: PRODUCT_A }]),
      (o.approved ?? kind === "create") ? ACTOR : null,
      reported ? new Date().toISOString() : null,
      o.failure ?? null,
      reported ? "a".repeat(64) : null,
    ],
  );
}

const insertProduct = (c: Q, columns: Readonly<Record<string, unknown>> = {}, tenant = TENANT_A): Promise<unknown> => {
  const all = { tenant_id: tenant, product_id: PRODUCT_A, ...columns };
  const names = Object.keys(all);
  return c.query(`INSERT INTO ${PRODUCTS} (${names.join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")})`, Object.values(all));
};
const ANSWER = { product: "{}", checked_at: new Date() };

const insertLink = (c: Q, source: string): Promise<unknown> =>
  c.query(
    `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source)
     VALUES (gen_random_uuid(), $1, $2, 'I', 'suggested', $3)`,
    [TENANT_A, PRODUCT_A, source],
  );

/** Run the down on its own connection (it has its own BEGIN, so a refusal leaves that session aborted). */
async function runDown(role: string | null = null): Promise<string | null> {
  const client = await guard().admin.connect();
  try {
    if (role !== null) await client.query(`SET ROLE ${role}`);
    // An empty, not unset, GUC: what a pooled session is left with.
    await client.query(`SELECT set_config('app.current_tenant', '', false)`);
    return await errorCode(() => client.query(downSql));
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.query("RESET ROLE").catch(() => undefined);
    client.release();
  }
}

const expectConstraint = (work: Promise<unknown>, constraint: string): Promise<void> => expect(work).rejects.toMatchObject({ constraint });

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) return;
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await env.admin.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'is-a', 'IS A', 'EGP'), ($2, 'is-b', 'IS B', 'EGP')`,
    [TENANT_A, TENANT_B],
  );
  await env.admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by) VALUES ($1, $2, 'Tea', 'standard', $3, $3)`,
    [PRODUCT_A, TENANT_A, ACTOR],
  );
  await insertLink(env.admin, "manual");
  await env.admin.query(upSql);
  // Re-grant after 0192: the helper's GRANT ON ALL TABLES covers only the tables that exist when it runs.
  await ensureAppRole(env);
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  if (skip()) return;
  for (const t of [...TABLES, "erpnext_item_map"]) await guard().admin.query(`DELETE FROM ${t}`);
});

describe("0192: objects and constraints", () => {
  it("every table is RLS enabled + forced with exactly the planned policies", async () => {
    if (skip()) return;
    for (const t of TABLES) {
      const r = await guard().admin.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, [t]);
      expect({ t, ...r.rows[0] }).toEqual({ t, relrowsecurity: true, relforcerowsecurity: true });
      const p = await guard().admin.query<{ cmd: string }>(`SELECT cmd FROM pg_policies WHERE tablename = $1 ORDER BY cmd`, [t]);
      expect({ t, cmds: p.rows.map((x) => x.cmd) }).toEqual({ t, cmds: POLICIES[t] });
    }
  });

  it("the setting holds an approver exactly when it creates", async () => {
    if (skip()) return;
    const a = guard().admin;
    await expectConstraint(insertSetting(a, "on"), `${SETTINGS}_mode`);
    await expectConstraint(insertSetting(a, "create", false), `${SETTINGS}_approval`);
    await expectConstraint(insertSetting(a, "check", true), `${SETTINGS}_approval`);
    await insertSetting(a, "create");
    await insertSetting(a, "off", false, TENANT_B);
  });

  it("a tenant has one open request, with an approver exactly when it creates, and a whole report or none", async () => {
    if (skip()) return;
    const a = guard().admin;
    await insertRequest(a);
    await expectConstraint(insertRequest(a, { kind: "create" }), "uq_erpnext_item_setup_requests_open");
    await insertRequest(a, { tenant: TENANT_B });
    await insertRequest(a, { status: "expired" });
    await insertRequest(a, { status: "completed", kind: "create" });
    await insertRequest(a, { status: "failed", failure: "not_ready" });
    const done = { status: "completed" };
    await expectConstraint(insertRequest(a, { ...done, kind: "edit" }), `${REQUESTS}_kind`);
    await expectConstraint(insertRequest(a, { ...done, kind: "create", approved: false }), `${REQUESTS}_approval`);
    await expectConstraint(insertRequest(a, { ...done, approved: true }), `${REQUESTS}_approval`);
    await expectConstraint(insertRequest(a, { ...done, lines: [] }), `${REQUESTS}_lines`);
    await expectConstraint(insertRequest(a, { ...done, lines: {} }), `${REQUESTS}_lines`);
    await expectConstraint(insertRequest(a, { ...done, reported: false }), `${REQUESTS}_report_whole`);
    await expectConstraint(insertRequest(a, { status: "expired", reported: true }), `${REQUESTS}_report_whole`);
    await expectConstraint(insertRequest(a, { status: "failed" }), `${REQUESTS}_failure`);
    await expectConstraint(insertRequest(a, { ...done, failure: "not_ready" }), `${REQUESTS}_failure`);
  });

  it("a product state has a reason exactly when held, whole parts, and a product of its own tenant", async () => {
    if (skip()) return;
    const a = guard().admin;
    await expectConstraint(insertProduct(a, { ...ANSWER, outcome: "lost" }), `${PRODUCTS}_outcome`);
    await expectConstraint(insertProduct(a, { ...ANSWER, outcome: "held" }), `${PRODUCTS}_reason`);
    await expectConstraint(insertProduct(a, { ...ANSWER, outcome: "none", reason: "x" }), `${PRODUCTS}_reason`);
    await expectConstraint(insertProduct(a, { reason: "x" }), `${PRODUCTS}_reason`);
    await expectConstraint(insertProduct(a, { outcome: "none" }), `${PRODUCTS}_answer`);
    await expectConstraint(insertProduct(a, { unit: "each" }), `${PRODUCTS}_unit`);
    await expectConstraint(insertProduct(a, { asked_by: ACTOR }), `${PRODUCTS}_asked`);
    await expectConstraint(insertProduct(a, { candidates: "{}" }), `${PRODUCTS}_candidates`);
    await expectConstraint(insertProduct(a, {}, TENANT_B), `${PRODUCTS}_product_fk`);
    await insertProduct(a, { ...ANSWER, outcome: "held", reason: "no_item_group", unit: "each", unit_chosen_by: ACTOR, unit_chosen_at: new Date() });
  });

  it("a link may come from a created Item", async () => {
    if (skip()) return;
    await insertLink(guard().admin, "created");
    await expectConstraint(insertLink(guard().admin, "guessed"), "erpnext_item_map_suggestion_source_valid");
  });
});

describe("0192: isolation under FORCE RLS as the app role", () => {
  it("reads and writes only the own tenant; an empty or unset GUC sees nothing", async () => {
    if (skip()) return;
    const a = guard().admin;
    await insertSetting(a, "check");
    await insertRequest(a);
    await insertProduct(a);
    for (const t of TABLES) {
      const count = (guc: string | null): Promise<number> =>
        asApp(guard(), guc, async (c) => (await c.query(`SELECT 1 FROM ${t}`)).rowCount ?? 0);
      expect({ t, seen: [await count(TENANT_A), await count(TENANT_B), await count(""), await count(null)] }).toEqual({ t, seen: [1, 0, 0, 0] });
      const removed = await asApp(guard(), TENANT_A, (c) => c.query(`DELETE FROM ${t}`));
      expect({ t, removed: removed.rowCount }).toEqual({ t, removed: t === REQUESTS ? 1 : 0 });
    }
    for (const write of [(c: Q) => insertSetting(c, "off"), (c: Q) => insertRequest(c), (c: Q) => insertProduct(c)]) {
      await expect(asApp(guard(), TENANT_B, write)).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("only a platform admin's transaction may turn creation on; the tenant may turn it off", async () => {
    if (skip()) return;
    const turnOn = `UPDATE ${SETTINGS} SET mode = 'create', approved_by = changed_by, approved_at = now()`;
    const platform = async (c: PoolClient): Promise<unknown> => c.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
    await expect(asApp(guard(), TENANT_A, (c) => insertSetting(c, "create"))).rejects.toMatchObject({ code: "42501" });
    await insertSetting(guard().admin, "check");
    await expect(asApp(guard(), TENANT_A, (c) => c.query(turnOn))).rejects.toMatchObject({ code: "42501" });
    const changed = await asApp(guard(), TENANT_A, async (c) => {
      await platform(c);
      return c.query(turnOn);
    });
    expect(changed.rowCount).toBe(1);
    await guard().admin.query(turnOn);
    const off = await asApp(guard(), TENANT_A, (c) => c.query(`UPDATE ${SETTINGS} SET mode = 'off', approved_by = NULL, approved_at = NULL`));
    expect(off.rowCount).toBe(1);
  });
});

describe("0192: down and up again", () => {
  it("refuses while a created link or a create request exists, also as a NOSUPERUSER owner", async () => {
    if (skip()) return;
    const a = guard().admin;
    const owner = { role: "rtv147_migration_owner", tables: [...TABLES, "tenants", "erpnext_item_map"], functions: [] };
    const asOwner = (): Promise<string | null> => asMigrationOwner(guard(), owner, () => runDown(owner.role));
    await insertLink(a, "created");
    expect([await runDown(), await asOwner()]).toEqual(["23001", "23001"]);
    await a.query(`DELETE FROM erpnext_item_map`);
    await insertRequest(a, { kind: "create", status: "expired" });
    expect([await runDown(), await asOwner()]).toEqual(["23001", "23001"]);
    expect((await a.query(`SELECT to_regclass('${REQUESTS}') AS t`)).rows[0]).toEqual({ t: REQUESTS });
  });

  it("otherwise drops everything, re-runs, and the up re-applies", async () => {
    if (skip()) return;
    const a = guard().admin;
    await insertLink(a, "barcode");
    await insertSetting(a, "check");
    await insertRequest(a);
    await insertProduct(a);
    expect(await runDown()).toBeNull();
    for (const t of TABLES) expect((await a.query(`SELECT to_regclass($1) AS t`, [t])).rows[0]).toEqual({ t: null });
    await a.query(`DELETE FROM erpnext_item_map`);
    await expectConstraint(insertLink(a, "created"), "erpnext_item_map_suggestion_source_valid");
    expect(await runDown()).toBeNull();
    expect(await errorCode(() => a.query(upSql))).toBeNull();
    await ensureAppRole(guard());
    await insertLink(a, "created");
  });
});
