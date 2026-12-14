/**
 * RT-1485 PR-16a-2b: `0162_pricing_legacy_import_delta` migration test (spec 044 §4.3; owner
 * decision 2026-11-23 "A: amend 0123", RT-1485 comment 18554).
 *
 * On a real PostgreSQL 16 with every earlier migration applied:
 *   - the Drizzle index matches the SQL (name and predicate);
 *   - a tenant can publish a second (and third) `legacy_import` revision, each as its own set,
 *     at any revision number, and the earlier published sets stay;
 *   - two UNPUBLISHED legacy import sets of one tenant are still refused (the new index), while a
 *     draft one per tenant is fine across tenants;
 *   - the rest of `pricing_revisions_published` is unchanged: a revision whose set is not
 *     published at it, or whose kind does not match the set's, is still refused at COMMIT;
 *   - a legacy_import set is still written only under the system privilege (0123, unchanged);
 *   - DOWN succeeds while every tenant has at most one import at revision 1, also as a
 *     NOSUPERUSER owner under FORCE RLS with the session GUC set to ''; it restores 0123's rules;
 *     UP again; DOWN REFUSES once a delta import is published.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { PoolClient } from "pg";

import { applyMigrationsBefore, asMigrationOwner, errorCode, inRolledBackTx } from "../_helpers/migration-spec";
import { startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0162_pricing_legacy_import_delta.sql";
const upSql = readFileSync(resolve(DRIZZLE_DIR, UP_NAME), "utf8");
const downSql = readFileSync(resolve(DRIZZLE_DIR, "0162_pricing_legacy_import_delta.down.sql"), "utf8");

const id = (n: string): string => `01620000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const ACTOR = id("0a0a1");
const CORR = id("0acc1");

let env: PgTestEnv | null = null;
let skipped = false;
const guard = (): PgTestEnv => env!;
const skip = (): boolean => skipped;

type Q = Pick<PoolClient, "query">;

async function seedTenant(tenant: string, slug: string): Promise<void> {
  await guard().admin.query(`INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, $2, $2, 'EGP')`, [tenant, slug]);
}

/** One legacy import, as the importer writes it: a draft set, the revision, then the set published at it. */
async function writeImport(c: Q, tenant: string, cs: string, revisionNo: number, revisionKind = "legacy_import"): Promise<void> {
  await c.query(`SELECT set_config('app.current_tenant', $1, true)`, [tenant]);
  await c.query(`SELECT set_config('app.system_privilege', 'pricing_legacy_import', true)`);
  await c.query(
    `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, created_by_user_id, correlation_id)
     VALUES ($1, $2, 'pricing', 'legacy_import', 'Legacy price import', 'draft', $3, $4)`,
    [cs, tenant, ACTOR, CORR],
  );
  await c.query(
    `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, correlation_id)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6)`,
    [tenant, revisionNo, cs, revisionKind, ACTOR, CORR],
  );
  await c.query(`UPDATE change_sets SET state = 'published', revision_no = $2, published_by_user_id = $3, published_at = now() WHERE id = $1`, [
    cs,
    revisionNo,
    ACTOR,
  ]);
}

/** Runs `fn` in a transaction and COMMITs it; returns the error message, or null. */
async function committed(fn: (c: PoolClient) => Promise<void>): Promise<string | null> {
  const c = await guard().admin.connect();
  try {
    await c.query("BEGIN");
    await fn(c);
    await c.query("COMMIT");
    return null;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    return (err as Error).message;
  } finally {
    c.release();
  }
}

/** The message of a refused statement inside an open transaction (a savepoint keeps it usable). */
async function sp(c: Q, fn: () => Promise<unknown>): Promise<string | null> {
  await c.query("SAVEPOINT s");
  try {
    await fn();
    await c.query("RELEASE SAVEPOINT s");
    return null;
  } catch (err) {
    await c.query("ROLLBACK TO SAVEPOINT s");
    return (err as Error).message;
  }
}

/** Runs a migration file on its own connection; returns the error message, or null. */
async function runFile(sql: string): Promise<string | null> {
  const c = await guard().admin.connect();
  try {
    await c.query(sql);
    return null;
  } catch (err) {
    return (err as Error).message;
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    c.release();
  }
}

const indexes = async (): Promise<string[]> =>
  (
    await guard().admin.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'change_sets' AND indexname LIKE 'ux_change_sets_one%'
        ORDER BY indexname`,
    )
  ).rows.map((r) => r.indexname);

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      skipped = true;
      return;
    }
    throw err;
  }
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await env.admin.query(`INSERT INTO users (id, email) VALUES ($1, 'rt1485-0162@test.invalid')`, [ACTOR]);
  await seedTenant(TENANT_A, "rt1485-0162-a");
  await seedTenant(TENANT_B, "rt1485-0162-b");
  // Both tenants already have their 0123-era initial import (revision 1).
  expect(await committed((c) => writeImport(c, TENANT_A, id("0a201"), 1))).toBeNull();
  expect(await committed((c) => writeImport(c, TENANT_B, id("0b201"), 1))).toBeNull();
  // Under 0123, a second import is refused (the rules this migration amends).
  expect(await committed((c) => writeImport(c, TENANT_A, id("0a299"), 2))).toMatch(/ux_change_sets_one_legacy_import/);
  await env.admin.query(upSql);
}, 300_000);

afterAll(async () => {
  if (env !== null) await stopPgEnv(env);
});

describe("0162_pricing_legacy_import_delta", () => {
  it("the Drizzle schema declares the new index with its predicate", () => {
    if (skip()) return;
    const src = readFileSync(resolve(__dirname, "..", "..", "src", "schema", "pricing", "pricing.ts"), "utf8");
    expect(src).toContain(`uniqueIndex("ux_change_sets_one_open_legacy_import")`);
    expect(src).toContain("${t.kind} = 'legacy_import' AND ${t.state} = 'draft'");
    expect(src).not.toContain(`"ux_change_sets_one_legacy_import"`);
  });

  it("replaces 0123's index", async () => {
    if (skip()) return;
    expect(await indexes()).toEqual(["ux_change_sets_one_open_legacy_import"]);
    const def = await guard().admin.query<{ d: string }>(`SELECT pg_get_indexdef('ux_change_sets_one_open_legacy_import'::regclass) AS d`);
    expect(def.rows[0]!.d).toMatch(/WHERE \(\(kind = 'legacy_import'::text\) AND \(state = 'draft'::text\)\)/);
  });

  it("DOWN restores 0123's rules while no delta import exists, also as a NOSUPERUSER owner with an empty GUC; UP again", async () => {
    if (skip()) return;
    const e = guard();
    const owner = {
      role: "rt1485_0162_down_owner",
      tables: ["change_sets", "pricing_revisions"],
      functions: ["pricing_revisions_published()"],
    };
    await asMigrationOwner(e, owner, async () => {
      await e.admin.query(`GRANT SELECT ON tenants TO ${owner.role}`);
      const c = await e.admin.connect();
      try {
        await c.query(`SET ROLE ${owner.role}`);
        await c.query(`SET app.current_tenant = ''`);
        expect(await errorCode(() => c.query(downSql))).toBeNull();
      } finally {
        await c.query("RESET app.current_tenant").catch(() => undefined);
        await c.query("RESET ROLE").catch(() => undefined);
        c.release();
        await e.admin.query(`REVOKE SELECT ON tenants FROM ${owner.role}`);
      }
    });
    expect(await indexes()).toEqual(["ux_change_sets_one_legacy_import"]);
    expect(await committed((c) => writeImport(c, TENANT_A, id("0a298"), 2))).toMatch(/ux_change_sets_one_legacy_import/);
    // Rerunnable.
    expect(await runFile(downSql)).toBeNull();
    expect(await runFile(upSql)).toBeNull();
    expect(await indexes()).toEqual(["ux_change_sets_one_open_legacy_import"]);
  });

  it("a later run publishes its own legacy_import set at the next revision; earlier sets stay published", async () => {
    if (skip()) return;
    expect(await committed((c) => writeImport(c, TENANT_A, id("0a202"), 2))).toBeNull();
    expect(await committed((c) => writeImport(c, TENANT_A, id("0a203"), 3))).toBeNull();
    const r = await guard().admin.query<{ revision_no: string; kind: string; state: string }>(
      `SELECT r.revision_no::text, r.kind, c.state FROM pricing_revisions r JOIN change_sets c ON c.tenant_id = r.tenant_id AND c.id = r.change_set_id
        WHERE r.tenant_id = $1 ORDER BY r.revision_no`,
      [TENANT_A],
    );
    expect(r.rows).toEqual([
      { revision_no: "1", kind: "legacy_import", state: "published" },
      { revision_no: "2", kind: "legacy_import", state: "published" },
      { revision_no: "3", kind: "legacy_import", state: "published" },
    ]);
  });

  it("one unpublished legacy import per tenant; other tenants are independent", async () => {
    if (skip()) return;
    await inRolledBackTx(guard().admin, async (c) => {
      await c.query(`SELECT set_config('app.system_privilege', 'pricing_legacy_import', true)`);
      const draft = (cs: string, tenant: string) =>
        c.query(
          `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, created_by_user_id, correlation_id)
           VALUES ($1, $2, 'pricing', 'legacy_import', 'Legacy price import', 'draft', $3, $4)`,
          [cs, tenant, ACTOR, CORR],
        );
      expect(await sp(c, () => draft(id("0a210"), TENANT_A))).toBeNull();
      expect(await sp(c, () => draft(id("0a211"), TENANT_A))).toMatch(/ux_change_sets_one_open_legacy_import/);
      expect(await sp(c, () => draft(id("0b210"), TENANT_B))).toBeNull();
    });
  });

  it("the other COMMIT-time rules are unchanged: kind must match, the set must be published at the revision, privilege required", async () => {
    if (skip()) return;
    expect(await committed((c) => writeImport(c, TENANT_B, id("0b202"), 2, "publish"))).toMatch(/a legacy_import change set publishes a legacy_import revision, not publish/);
    expect(
      await committed(async (c) => {
        await c.query(`SELECT set_config('app.current_tenant', $1, true)`, [TENANT_B]);
        await c.query(`SELECT set_config('app.system_privilege', 'pricing_legacy_import', true)`);
        await c.query(
          `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, created_by_user_id, correlation_id)
           VALUES ($1, $2, 'pricing', 'legacy_import', 'x', 'draft', $3, $4)`,
          [id("0b203"), TENANT_B, ACTOR, CORR],
        );
        await c.query(
          `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, correlation_id)
           VALUES (gen_random_uuid(), $1, 2, $2, 'legacy_import', $3, $4)`,
          [TENANT_B, id("0b203"), ACTOR, CORR],
        );
      }),
    ).toMatch(/is not published at it/);
    expect(
      await committed(async (c) => {
        await c.query(
          `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, created_by_user_id, correlation_id)
           VALUES ($1, $2, 'pricing', 'legacy_import', 'x', 'draft', $3, $4)`,
          [id("0b204"), TENANT_B, ACTOR, CORR],
        );
      }),
    ).toMatch(/written only by the system import path/);
  });

  it("DOWN refuses once a delta import is published, and changes nothing", async () => {
    if (skip()) return;
    expect(await runFile(downSql)).toMatch(/0162 down refused: 2 delta legacy import\(s\) are published/);
    expect(await indexes()).toEqual(["ux_change_sets_one_open_legacy_import"]);
  });
});
