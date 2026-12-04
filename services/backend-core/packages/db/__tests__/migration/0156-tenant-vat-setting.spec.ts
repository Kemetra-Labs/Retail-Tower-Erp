/**
 * RT-1694 slice 2: `0156_tenant_vat_setting` + `0157_vat_apply_open_idx` migration test.
 *
 * Validates `packages/db/drizzle/0156_tenant_vat_setting.sql` (+ `.down.sql`) and `0157_vat_apply_open_idx.sql`
 * (+ `.down.sql`) on a real PostgreSQL (Testcontainers), applied on top of every earlier migration with tenants and
 * an existing `tenant.provision` and `credential.rotate` request already present (the UPGRADE path):
 *   - `tenant_vat_setting_revisions` is FORCE RLS, append-only (SELECT and INSERT policies only, no UPDATE or DELETE);
 *   - the reason bounds, the same-tenant composite FK from a request to a revision;
 *   - `erp_provisioning_request`: existing rows validate with a NULL VAT pair; the `tenant.vat.apply` kind is routed
 *     like `credential.rotate` and always carries `vat_registered`; a kind other than provision / vat.apply carries
 *     none; one open `tenant.vat.apply` per tenant (0157);
 *   - RLS as the NOBYPASSRLS app role: own tenant only, an empty GUC sees nothing (no 22P02), a platform admin reads
 *     every tenant but cannot insert, nothing is updated or deleted;
 *   - the down refuses while any revision or VAT-carrying request exists (also as a NOSUPERUSER owner under FORCE
 *     RLS), otherwise drops the table and columns and restores the old CHECKs; the up re-applies cleanly.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { PoolClient } from "pg";

import { expectSingleConcurrentStatement } from "../_helpers/concurrent-index-migration";
import { applyMigrationsBefore, asApp, asMigrationOwner, errorCode } from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0156_tenant_vat_setting.sql";
const UP_PATH = resolve(DRIZZLE_DIR, UP_NAME);
const DOWN_PATH = resolve(DRIZZLE_DIR, "0156_tenant_vat_setting.down.sql");
const IDX_UP_PATH = resolve(DRIZZLE_DIR, "0157_vat_apply_open_idx.sql");
const IDX_DOWN_PATH = resolve(DRIZZLE_DIR, "0157_vat_apply_open_idx.down.sql");

const id = (n: string): string => `16940000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const REG_A = id("0a301");
const REG_B = id("0b301");
const ACTOR = id("0c001");
const EXISTING_PROVISION = id("0e001");
const EXISTING_ROTATE = id("0e002");
const TABLE = "tenant_vat_setting_revisions";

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

function nextId(): string {
  seq += 1;
  return `16940000-0000-7000-8000-00000001${String(seq).padStart(4, "0")}`;
}

async function seedBefore(pgEnv: PgTestEnv): Promise<void> {
  const a = pgEnv.admin;
  await a.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES
       ($1, 'vat-a', 'Vat A', 'EGP'), ($2, 'vat-b', 'Vat B', 'EGP')`,
    [TENANT_A, TENANT_B],
  );
  await a.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'vat-actor@fixture.invalid', NULL)`, [ACTOR]);
  await a.query(
    `INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by, managed_by)
     VALUES ($1, $3, 'Vat A', 'vat-site-a', 'pilot', $5, 'provisioner'), ($2, $4, 'Vat B', 'vat-site-b', 'pilot', $5, 'provisioner')`,
    [REG_A, REG_B, TENANT_A, TENANT_B, ACTOR],
  );
  // Existing (pre-0156) requests: the new constraints must validate over them.
  await a.query(
    `INSERT INTO erp_provisioning_request (id, tenant_id, kind, site_name, template_id, template_version)
     VALUES ($1, $2, 'tenant.provision', 'vat-a', 'egypt-retail', 1)`,
    [EXISTING_PROVISION, TENANT_A],
  );
  await a.query(
    `INSERT INTO erp_provisioning_request
       (id, tenant_id, kind, site_name, template_id, template_version, connector_registration_id, routed_host_label, rotation_trigger)
     VALUES ($1, $2, 'credential.rotate', 'vat-b', 'egypt-retail', 1, $3, 'lab-03', 'forced')`,
    [EXISTING_ROTATE, TENANT_B, REG_B],
  );
}

interface RevisionOver {
  id?: string;
  tenant?: string;
  vat?: boolean;
  reason?: string;
}

async function insertRevision(c: { query: PoolClient["query"] }, o: RevisionOver = {}): Promise<string> {
  const revisionId = o.id ?? nextId();
  await c.query(
    `INSERT INTO tenant_vat_setting_revisions (id, tenant_id, vat_registered, reason, created_by_user_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [revisionId, o.tenant ?? TENANT_A, o.vat ?? true, o.reason ?? "Registered", ACTOR],
  );
  return revisionId;
}

interface ApplyOver {
  tenant?: string;
  registration?: string | null;
  host?: string | null;
  vat?: boolean | null;
  revision?: string | null;
  status?: string;
}

function insertVatApply(o: ApplyOver = {}): Promise<unknown> {
  const status = o.status ?? "requested";
  const terminal = ["succeeded", "failed_permanent", "compensated", "cancelled"].includes(status);
  return guard().admin.query(
    `INSERT INTO erp_provisioning_request
       (id, tenant_id, kind, status, terminal_at, site_name, template_id, template_version, connector_registration_id,
        routed_host_label, vat_registered, vat_revision_id)
     VALUES ($1, $2, 'tenant.vat.apply', $3, CASE WHEN $4 THEN now() END, 'vat-a', 'egypt-retail', 1, $5, $6, $7, $8)`,
    [
      nextId(),
      o.tenant ?? TENANT_A,
      status,
      terminal,
      o.registration === undefined ? REG_A : o.registration,
      o.host === undefined ? "lab-03" : o.host,
      o.vat === undefined ? true : o.vat,
      o.revision ?? null,
    ],
  );
}

async function cleanup(): Promise<void> {
  const a = guard().admin;
  await a.query(`DELETE FROM erp_provisioning_request WHERE id NOT IN ($1, $2)`, [EXISTING_PROVISION, EXISTING_ROTATE]);
  await a.query(`UPDATE erp_provisioning_request SET vat_registered = NULL, vat_revision_id = NULL`);
  await a.query(`DELETE FROM tenant_vat_setting_revisions`);
}

async function expectCode(work: Promise<unknown>, code: string): Promise<void> {
  await expect(work).rejects.toMatchObject({ code });
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
    await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
    await seedBefore(env);
  } catch (err: unknown) {
    dockerSkipReason = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      // eslint-disable-next-line no-console
      console.warn(`\n[0156-tenant-vat-setting.spec] Docker NOT AVAILABLE, skipping. Reason: ${dockerSkipReason}\n`);
      return;
    }
    throw new Error(`Container start failed: ${dockerSkipReason}`);
  }
  upSql = readFileSync(UP_PATH, "utf8");
  downSql = readFileSync(DOWN_PATH, "utf8");
  idxUpSql = readFileSync(IDX_UP_PATH, "utf8");
  idxDownSql = readFileSync(IDX_DOWN_PATH, "utf8");
  await env.admin.query(upSql);
  await env.admin.query(idxUpSql);
  // Re-grant AFTER 0156: ensureAppRole's GRANT ON ALL TABLES only covers tables that exist at grant time.
  await ensureAppRole(env);
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  if (skip() || !env) return;
  await cleanup();
});

describe("0156: files exist", () => {
  it("up + down migration files are present for 0156 and 0157", () => {
    for (const p of [UP_PATH, DOWN_PATH, IDX_UP_PATH, IDX_DOWN_PATH]) expect(existsSync(p)).toBe(true);
  });

  it("0157 up and down are each one CONCURRENTLY statement (the runner wraps a multi-statement file)", () => {
    expectSingleConcurrentStatement(IDX_UP_PATH);
    expectSingleConcurrentStatement(IDX_DOWN_PATH);
  });
});

describe("0156: the revision table", () => {
  it("is RLS enabled + forced with exactly SELECT and INSERT policies (append-only)", async () => {
    if (skip()) return;
    const a = guard().admin;
    const rls = await a.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, [TABLE]);
    expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const cmds = await a.query<{ cmd: string }>(`SELECT DISTINCT cmd FROM pg_policies WHERE tablename = $1 ORDER BY cmd`, [TABLE]);
    expect(cmds.rows.map((r) => r.cmd)).toEqual(["INSERT", "SELECT"]);
  });

  it("bounds the reason to 1..200 characters", async () => {
    if (skip()) return;
    const a = guard().admin;
    await expectCode(insertRevision(a, { reason: "" }), "23514");
    await expectCode(insertRevision(a, { reason: "r".repeat(201) }), "23514");
    await insertRevision(a, { reason: "r".repeat(200) });
  });
});

describe("0156: erp_provisioning_request", () => {
  it("validated every constraint over the existing rows, which carry no VAT value", async () => {
    if (skip()) return;
    const a = guard().admin;
    const invalid = await a.query(
      `SELECT conname FROM pg_constraint WHERE conrelid = 'erp_provisioning_request'::regclass AND NOT convalidated`,
    );
    expect(invalid.rows).toEqual([]);
    const rows = await a.query(`SELECT vat_registered, vat_revision_id FROM erp_provisioning_request ORDER BY id`);
    expect(rows.rows).toEqual([
      { vat_registered: null, vat_revision_id: null },
      { vat_registered: null, vat_revision_id: null },
    ]);
  });

  it("a tenant.provision may carry the default (no revision) or a same-tenant revision, never another tenant's", async () => {
    if (skip()) return;
    const a = guard().admin;
    const revA = await insertRevision(a, { tenant: TENANT_A });
    const revB = await insertRevision(a, { tenant: TENANT_B });
    const set = (vat: boolean | null, rev: string | null): Promise<unknown> =>
      a.query(`UPDATE erp_provisioning_request SET vat_registered = $2, vat_revision_id = $3 WHERE id = $1`, [EXISTING_PROVISION, vat, rev]);
    await set(false, null);
    await set(true, revA);
    await expectCode(set(true, revB), "23503");
    await expectCode(set(null, revA), "23514");
  });

  it("a kind that carries no VAT value refuses one", async () => {
    if (skip()) return;
    await expectCode(
      guard().admin.query(`UPDATE erp_provisioning_request SET vat_registered = false WHERE id = $1`, [EXISTING_ROTATE]),
      "23514",
    );
  });

  it("tenant.vat.apply is routed to a host, names its registration, carries vat_registered and no rotation trigger", async () => {
    if (skip()) return;
    const rev = await insertRevision(guard().admin);
    await insertVatApply({ revision: rev, status: "cancelled" });
    await expectCode(insertVatApply({ host: null }), "23514");
    await expectCode(insertVatApply({ registration: null }), "23514");
    await expectCode(insertVatApply({ vat: null }), "23514");
    await expectCode(
      guard().admin.query(
        `INSERT INTO erp_provisioning_request
           (id, tenant_id, kind, site_name, template_id, template_version, connector_registration_id, routed_host_label,
            rotation_trigger, vat_registered)
         VALUES ($1, $2, 'tenant.vat.apply', 'vat-a', 'egypt-retail', 1, $3, 'lab-03', 'forced', true)`,
        [nextId(), TENANT_A, REG_A],
      ),
      "23514",
    );
  });

  it("allows one open tenant.vat.apply per tenant (0157); a terminal one does not count", async () => {
    if (skip()) return;
    await insertVatApply({ status: "cancelled" });
    await insertVatApply();
    await expectCode(insertVatApply(), "23505");
    await insertVatApply({ tenant: TENANT_B, registration: REG_B });
  });
});

describe("0156: tenant isolation under FORCE RLS as the app role", () => {
  it("reads only the own tenant; an unset or empty GUC reads nothing (no 22P02); a platform admin reads all", async () => {
    if (skip()) return;
    await insertRevision(guard().admin, { tenant: TENANT_A });
    await insertRevision(guard().admin, { tenant: TENANT_B });
    const count = (tenant: string | null): Promise<number> =>
      asApp(guard(), tenant, async (c) => (await c.query(`SELECT 1 FROM ${TABLE}`)).rowCount ?? 0);
    expect(await count(TENANT_A)).toBe(1);
    expect(await count(TENANT_B)).toBe(1);
    expect(await count(null)).toBe(0);
    expect(await count("")).toBe(0);
    const platform = await asApp(guard(), "", async (c) => {
      await c.query("SELECT set_config('app.is_platform_admin', 'true', true)");
      return (await c.query(`SELECT 1 FROM ${TABLE}`)).rowCount ?? 0;
    });
    expect(platform).toBe(2);
  });

  it("inserts land only in the own tenant (42501); a platform admin cannot insert; nothing is updated or deleted", async () => {
    if (skip()) return;
    await asApp(guard(), TENANT_A, (c) => insertRevision(c, { tenant: TENANT_A }));
    await expectCode(asApp(guard(), TENANT_A, (c) => insertRevision(c, { tenant: TENANT_B })), "42501");
    await expectCode(asApp(guard(), "", (c) => insertRevision(c, { tenant: TENANT_A })), "42501");
    await expectCode(
      asApp(guard(), "", async (c) => {
        await c.query("SELECT set_config('app.is_platform_admin', 'true', true)");
        return insertRevision(c, { tenant: TENANT_A });
      }),
      "42501",
    );
    await insertRevision(guard().admin, { tenant: TENANT_A });
    const upd = await asApp(guard(), TENANT_A, (c) => c.query(`UPDATE ${TABLE} SET reason = 'x' WHERE tenant_id = $1`, [TENANT_A]));
    expect(upd.rowCount).toBe(0);
    const del = await asApp(guard(), TENANT_A, (c) => c.query(`DELETE FROM ${TABLE} WHERE tenant_id = $1`, [TENANT_A]));
    expect(del.rowCount).toBe(0);
  });
});

describe("0156: down and up again", () => {
  const runDown = async (): Promise<string | null> => {
    const client = await guard().admin.connect();
    try {
      return await errorCode(() => client.query(downSql));
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  };

  it("reads as a NOSUPERUSER owner under FORCE RLS with the GUC pre-set to ''", async () => {
    if (skip()) return;
    const e = guard();
    await asMigrationOwner(e, { role: "mig_owner_0156", tables: [TABLE], functions: [] }, async () => {
      const client = await e.admin.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL ROLE mig_owner_0156");
        await client.query("SELECT set_config('app.current_tenant', '', true)");
        const r = await client.query(`SELECT count(*)::int AS n FROM ${TABLE}`);
        expect(r.rows[0]).toEqual({ n: 0 });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });
  });

  it("the down refuses while a revision or a VAT-carrying request exists (P0001)", async () => {
    if (skip()) return;
    const a = guard().admin;
    await insertRevision(a);
    expect(await runDown()).toBe("P0001");
    await cleanup();
    await a.query(`UPDATE erp_provisioning_request SET vat_registered = false WHERE id = $1`, [EXISTING_PROVISION]);
    expect(await runDown()).toBe("P0001");
    const still = await a.query(`SELECT to_regclass('${TABLE}') AS t`);
    expect(still.rows[0]).toEqual({ t: TABLE });
  });

  it("the down refuses as a NOSUPERUSER owner under FORCE RLS too (a bare count would see no rows)", async () => {
    if (skip()) return;
    await insertRevision(guard().admin, { tenant: TENANT_B });
    const e = guard();
    const owner = { role: "rt1694_migration_owner", tables: [TABLE, "erp_provisioning_request", "tenants"], functions: [] };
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
    const still = await e.admin.query(`SELECT to_regclass('${TABLE}') AS t`);
    expect(still.rows[0]).toEqual({ t: TABLE });
  });

  it("with no VAT row the down drops the table and columns and restores the old CHECKs; the up re-applies", async () => {
    if (skip()) return;
    const a = guard().admin;
    await a.query(idxDownSql);
    await a.query(downSql);
    expect((await a.query(`SELECT to_regclass('${TABLE}') AS t`)).rows[0]).toEqual({ t: null });
    const cols = await a.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name = 'erp_provisioning_request' AND column_name IN ('vat_registered', 'vat_revision_id')`,
    );
    expect(cols.rows).toEqual([]);
    await expectCode(
      a.query(
        `INSERT INTO erp_provisioning_request
           (id, tenant_id, kind, site_name, template_id, template_version, connector_registration_id, routed_host_label)
         VALUES ($1, $2, 'tenant.vat.apply', 'vat-a', 'egypt-retail', 1, $3, 'lab-03')`,
        [nextId(), TENANT_A, REG_A],
      ),
      "23514",
    );
    expect(await errorCode(() => a.query(downSql))).toBeNull();
    expect(await errorCode(() => a.query(upSql))).toBeNull();
    expect(await errorCode(() => a.query(idxUpSql))).toBeNull();
    await ensureAppRole(guard());
    const back = await a.query(`SELECT relforcerowsecurity FROM pg_class WHERE relname = $1`, [TABLE]);
    expect(back.rows[0]).toEqual({ relforcerowsecurity: true });
  });
});
