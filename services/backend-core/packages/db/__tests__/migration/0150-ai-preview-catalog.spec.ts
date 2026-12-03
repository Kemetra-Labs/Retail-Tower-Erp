/**
 * RT-1641 (W8): `0150_ai_preview_catalog` migration test.
 *
 * Validates `packages/db/drizzle/0150_ai_preview_catalog.sql` (+ `.down.sql`):
 *   - up publishes `ai_preview@1` with exactly one feature
 *     (`ai.manager_sales.ask_explain`) and one request meter;
 *   - it grants nothing: no entitlement revision is written and `core@1` still
 *     has no feature (default-deny);
 *   - the version is sealed (0055 trigger): no feature can be added later;
 *   - DOWN -> DOWN (rerun) -> UP as a NOSUPERUSER migration owner under FORCE
 *     RLS; the down removes only `ai_preview` rows and leaves its temporary
 *     policies and disabled triggers behind in no case;
 *   - the down REFUSES (23503) while a revision names `ai_preview@1`.
 *
 * Docker policy: missing Docker is a HARD failure unless
 * MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asMigrationOwner, runSqlFile } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0150_ai_preview_catalog.sql";
const UP_PATH = resolve(DRIZZLE_DIR, UP_NAME);
const DOWN_PATH = resolve(DRIZZLE_DIR, "0150_ai_preview_catalog.down.sql");

const TENANT = "01500000-0000-7000-8000-00000000a001";
const ADMIN_USER = "01500000-0000-7000-8000-00000000a0a1";
const FEATURE = "ai.manager_sales.ask_explain";
const CATALOG_TABLES = ["ai_plan_catalog", "ai_plan_catalog_features", "ai_plan_catalog_meters"];

let env: PgTestEnv | null = null;
let dockerSkipReason: string | null = null;

const skip = (): boolean => dockerSkipReason !== null && process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1";

function guard(): PgTestEnv {
  if (!env) throw new Error(`Docker unavailable: ${dockerSkipReason}`);
  return env;
}

async function previewCounts(): Promise<number[]> {
  const a = guard().admin;
  const counts: number[] = [];
  for (const table of CATALOG_TABLES) {
    const r = await a.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE plan_code = 'ai_preview'`);
    counts.push(r.rows[0]!.n);
  }
  return counts;
}

/** The 0150 down's temporary policies and the catalogue's disabled user triggers (both must be none). */
async function leftovers(): Promise<{ policies: number; disabledTriggers: number }> {
  const a = guard().admin;
  const p = await a.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_policies WHERE policyname LIKE '%_0150_down'`);
  const t = await a.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM pg_trigger
      WHERE tgrelid = ANY (ARRAY['ai_plan_catalog'::regclass, 'ai_plan_catalog_features'::regclass, 'ai_plan_catalog_meters'::regclass])
        AND NOT tgisinternal AND tgenabled = 'D'`,
  );
  return { policies: p.rows[0]!.n, disabledTriggers: t.rows[0]!.n };
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
    await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  } catch (err: unknown) {
    dockerSkipReason = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      // eslint-disable-next-line no-console
      console.warn(`\n[0150-ai-preview-catalog.spec] Docker NOT AVAILABLE, skipping. Reason: ${dockerSkipReason}\n`);
      return;
    }
    throw new Error(`Container start failed: ${dockerSkipReason}`);
  }
  const a = env.admin;
  await a.query(`INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'aip-a', 'AI preview A', 'USD')`, [TENANT]);
  await a.query(`INSERT INTO users (id, email, is_platform_admin) VALUES ($1, 'platform@rt1641.example', true)`, [ADMIN_USER]);
  await a.query(readFileSync(UP_PATH, "utf8"));
}, 180_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

describe("0150: files exist", () => {
  it("up + down migration files are present", () => {
    expect(existsSync(UP_PATH)).toBe(true);
    expect(existsSync(DOWN_PATH)).toBe(true);
  });
});

describe("0150: up", () => {
  it("publishes ai_preview@1 with exactly one feature and one request meter", async () => {
    if (skip()) return;
    const a = guard().admin;
    const features = await a.query(`SELECT catalog_version, feature_id FROM ai_plan_catalog_features WHERE plan_code = 'ai_preview'`);
    expect(features.rows).toEqual([{ catalog_version: 1, feature_id: FEATURE }]);
    const meters = await a.query(
      `SELECT feature_id, meter, unit, window_kind, meter_scope, limit_value::int AS limit_value
         FROM ai_plan_catalog_meters WHERE plan_code = 'ai_preview'`,
    );
    expect(meters.rows).toEqual([
      {
        feature_id: FEATURE,
        meter: "ai.manager_sales.ask_explain.requests",
        unit: "request",
        window_kind: "month",
        meter_scope: "tenant",
        limit_value: 500,
      },
    ]);
  });

  it("grants nothing: no revision is written and core@1 still has no feature", async () => {
    if (skip()) return;
    const a = guard().admin;
    expect((await a.query(`SELECT 1 FROM tenant_ai_entitlements`)).rowCount).toBe(0);
    expect((await a.query(`SELECT 1 FROM ai_plan_catalog_features WHERE plan_code = 'core'`)).rowCount).toBe(0);
  });

  it("seals the version: a feature added in a later transaction is refused (42501)", async () => {
    if (skip()) return;
    const client = await guard().admin.connect();
    try {
      await client.query("BEGIN");
      await expect(
        client.query(`INSERT INTO ai_plan_catalog_features (plan_code, catalog_version, feature_id) VALUES ('ai_preview', 1, 'ai.other.feature')`),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
});

describe("0150: down", () => {
  const owner = {
    role: "rt1641_down_owner",
    tables: [...CATALOG_TABLES, "tenant_ai_entitlements"],
    functions: ["ai_entitlements_append_only()", "ai_plan_catalog_version_open()"],
  };

  it("DOWN -> DOWN -> UP as a NOSUPERUSER owner under FORCE RLS removes and restores only ai_preview", async () => {
    if (skip()) return;
    const e = guard();
    await asMigrationOwner(e, owner, async () => {
      expect(await runSqlFile(e, DOWN_PATH, owner.role)).toBeNull();
      expect(await previewCounts()).toEqual([0, 0, 0]);
      expect((await e.admin.query(`SELECT 1 FROM ai_plan_catalog WHERE plan_code = 'core'`)).rowCount).toBe(1);
      expect(await leftovers()).toEqual({ policies: 0, disabledTriggers: 0 });
      expect(await runSqlFile(e, DOWN_PATH, owner.role)).toBeNull();
      expect(await previewCounts()).toEqual([0, 0, 0]);
      expect(await runSqlFile(e, UP_PATH, owner.role)).toBeNull();
      expect(await previewCounts()).toEqual([1, 1, 1]);
    });
  });

  it("REFUSES (23503) while a revision names ai_preview@1, and leaves nothing behind", async () => {
    if (skip()) return;
    const e = guard();
    const hash = createHash("sha256").update("rt1641-test").digest();
    await e.admin.query(
      `INSERT INTO tenant_ai_entitlements
         (id, tenant_id, entitlement_version, plan_code, catalog_version, state, effective_from, effective_until,
          source, reason, created_by_user_id, content_hash)
       VALUES (gen_random_uuid(), $1, 1, 'ai_preview', 1, 'trial', now(), now() + interval '7 days',
               'manual_platform', 'rt1641 test grant', $2, $3)`,
      [TENANT, ADMIN_USER, hash],
    );
    await asMigrationOwner(e, owner, async () => {
      expect(await runSqlFile(e, DOWN_PATH, owner.role)).toBe("23503");
    });
    expect(await previewCounts()).toEqual([1, 1, 1]);
    expect(await leftovers()).toEqual({ policies: 0, disabledTriggers: 0 });
  });
});
