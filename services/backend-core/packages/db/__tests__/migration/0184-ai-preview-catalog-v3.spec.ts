/**
 * RTV-74: `0184_ai_preview_catalog_v3` migration test.
 *
 *   - up publishes `ai_preview@3` with the five built Asks, one request meter each, and leaves
 *     `ai_preview@1` (0150) and `ai_preview@2` (0166) as they were;
 *   - it grants nothing: no entitlement revision is written;
 *   - DOWN -> DOWN (rerun) -> UP as a NOSUPERUSER migration owner under FORCE RLS; the down removes only
 *     version 3 and leaves no temporary policy or disabled trigger behind;
 *   - the down REFUSES (23503) while a revision names `ai_preview@3`, a revoked one included, and is not
 *     held up by a revision that names version 2.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asMigrationOwner, runSqlFile, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0184_ai_preview_catalog_v3.sql";
const UP_PATH = resolve(DRIZZLE_DIR, UP_NAME);
const DOWN_PATH = resolve(DRIZZLE_DIR, "0184_ai_preview_catalog_v3.down.sql");

const TENANT = "01840000-0000-7000-8000-00000000a001";
const ADMIN_USER = "01840000-0000-7000-8000-00000000a0a1";
const ASKS = [
  "ai.manager_catalog.ask_explain",
  "ai.manager_ops.ask_explain",
  "ai.manager_sales.ask_explain",
  "ai.manager_shift.ask_explain",
  "ai.manager_stock.ask_explain",
];
const CATALOG_TABLES = ["ai_plan_catalog", "ai_plan_catalog_features", "ai_plan_catalog_meters"];
const OWNER = {
  role: "rtv74_down_owner",
  tables: [...CATALOG_TABLES, "tenant_ai_entitlements"],
  functions: ["ai_entitlements_append_only()", "ai_plan_catalog_version_open()"],
};

let env: PgTestEnv | null = null;

/** Rows of one `ai_preview` version: [version, features, meters]. */
async function counts(version: number): Promise<number[]> {
  const out: number[] = [];
  for (const table of CATALOG_TABLES) {
    const r = await env!.admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${table} WHERE plan_code = 'ai_preview' AND catalog_version = $1`,
      [version],
    );
    out.push(r.rows[0]!.n);
  }
  return out;
}

/** The down's temporary policies and the catalogue's disabled user triggers (both must be none). */
async function leftovers(): Promise<number[]> {
  const p = await env!.admin.query(`SELECT 1 FROM pg_policies WHERE policyname LIKE '%_0184_down'`);
  const t = await env!.admin.query(
    `SELECT 1 FROM pg_trigger
      WHERE tgrelid = ANY (ARRAY['ai_plan_catalog'::regclass, 'ai_plan_catalog_features'::regclass, 'ai_plan_catalog_meters'::regclass])
        AND NOT tgisinternal AND tgenabled = 'D'`,
  );
  return [p.rowCount ?? -1, t.rowCount ?? -1];
}

async function insertRevision(version: number, catalogVersion: number | null, state: string): Promise<void> {
  await env!.admin.query(
    `INSERT INTO tenant_ai_entitlements
       (id, tenant_id, entitlement_version, base_version, plan_code, catalog_version, state, effective_from, effective_until,
        source, reason, created_by_user_id, content_hash)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, now(), CASE WHEN $6 = 'trial' THEN now() + interval '7 days' END,
             'manual_platform', 'rtv74 test', $7, $8)`,
    [
      TENANT,
      version,
      version === 1 ? null : version - 1,
      catalogVersion === null ? null : "ai_preview",
      catalogVersion,
      state,
      ADMIN_USER,
      createHash("sha256").update(`rtv74-${version}`).digest(),
    ],
  );
}

beforeAll(async () => {
  ({ env } = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1"));
  if (env === null) return;
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await env.admin.query(`INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'rtv74-a', 'RTV-74 A', 'EGP')`, [TENANT]);
  await env.admin.query(`INSERT INTO users (id, email, is_platform_admin) VALUES ($1, 'platform@rtv74.example', true)`, [ADMIN_USER]);
  await env.admin.query(readFileSync(UP_PATH, "utf8"));
}, 180_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

describe("0184: up", () => {
  it("publishes ai_preview@3 with the five built Asks and one monthly request meter each", async () => {
    if (env === null) return;
    const meters = await env.admin.query(
      `SELECT f.feature_id, m.meter, m.unit, m.window_kind, m.meter_scope, m.limit_value::int AS limit_value
         FROM ai_plan_catalog_features f
         LEFT JOIN ai_plan_catalog_meters m USING (plan_code, catalog_version, feature_id)
        WHERE f.plan_code = 'ai_preview' AND f.catalog_version = 3 ORDER BY 1`,
    );
    expect(meters.rows).toEqual(
      ASKS.map((id) => ({ feature_id: id, meter: `${id}.requests`, unit: "request", window_kind: "month", meter_scope: "tenant", limit_value: 500 })),
    );
  });

  it("leaves ai_preview@1 and @2 as they were and grants nothing", async () => {
    if (env === null) return;
    expect(await counts(1)).toEqual([1, 1, 1]);
    expect(await counts(2)).toEqual([1, 4, 4]);
    expect((await env.admin.query(`SELECT 1 FROM tenant_ai_entitlements`)).rowCount).toBe(0);
    expect((await env.admin.query(`SELECT 1 FROM ai_plan_catalog_features WHERE plan_code = 'core'`)).rowCount).toBe(0);
  });
});

describe("0184: down", () => {
  it("DOWN -> DOWN -> UP as a NOSUPERUSER owner removes and restores only version 3, also beside a version 2 grant", async () => {
    if (env === null) return;
    const e = env;
    await insertRevision(1, 2, "trial");
    await asMigrationOwner(e, OWNER, async () => {
      for (let i = 0; i < 2; i++) {
        expect(await runSqlFile(e, DOWN_PATH, OWNER.role)).toBeNull();
        expect(await counts(3)).toEqual([0, 0, 0]);
        expect(await counts(1)).toEqual([1, 1, 1]);
        expect(await counts(2)).toEqual([1, 4, 4]);
        expect(await leftovers()).toEqual([0, 0]);
      }
      expect(await runSqlFile(e, UP_PATH, OWNER.role)).toBeNull();
      expect(await counts(3)).toEqual([1, 5, 5]);
    });
  });

  it("REFUSES (23503) once a revision named ai_preview@3, even after it was revoked, and leaves nothing behind", async () => {
    if (env === null) return;
    const e = env;
    await insertRevision(2, 3, "trial");
    await insertRevision(3, null, "none");
    await asMigrationOwner(e, OWNER, async () => {
      expect(await runSqlFile(e, DOWN_PATH, OWNER.role)).toBe("23503");
    });
    expect(await counts(3)).toEqual([1, 5, 5]);
    expect(await leftovers()).toEqual([0, 0]);
  });
});
