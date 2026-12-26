/**
 * RTV-21 (C1) — the R2 startup guard against a real Postgres with every migration applied, on the
 * non-superuser, NOBYPASSRLS `app_test` role: the same RLS view the API and the worker have.
 *
 * Proves (spec 044 §14.5 C1): this build starts on all-`legacy` rows and refuses on a `pricing` or
 * a `cutover_in_progress` row, whatever the tenant's status; a declaring build starts on a
 * `pricing` row; a row that cannot be seen, a missing grant and an unmigrated database refuse.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import {
  assertPricingAuthoritySupported,
  BUILD_SUPPORTS_PRICING_AUTHORITY,
} from "../../src/helpers/pricing-startup-guard";
import {
  APP_ROLE_NAME,
  APP_ROLE_PASSWORD,
  applyAllUpAndCreateAppRole,
  startPgEnv,
  stopPgEnv,
  type PgTestEnv,
} from "../_helpers/postgres-container";

const T1 = "0a000000-0000-7000-8000-000000021c01";
const T2 = "0a000000-0000-7000-8000-000000021c02";
const DELETED = "0a000000-0000-7000-8000-000000021c03";

let env: PgTestEnv | null = null;

function pg(): PgTestEnv {
  if (!env) throw new Error("env not initialized");
  return env;
}
const skip = (): boolean => env === null;
const appUrl = (database = "test"): string =>
  `postgres://${APP_ROLE_NAME}:${APP_ROLE_PASSWORD}@${pg().host}:${pg().port}/${database}`;

const setAuthority = (tenantId: string, authority: string): Promise<unknown> =>
  pg().admin.query(`UPDATE tenant_pricing_authority SET authority = $2 WHERE tenant_id = $1`, [tenantId, authority]);

async function expectRefusalWithoutGrant(): Promise<void> {
  await pg().admin.query(`REVOKE SELECT ON tenant_pricing_authority FROM ${APP_ROLE_NAME}`);
  try {
    await expect(assertPricingAuthoritySupported(appUrl(), false)).rejects.toThrow(
      /permission denied.*pricing-authority-domain-grants\.sql/,
    );
  } finally {
    await pg().admin.query(`GRANT SELECT ON tenant_pricing_authority TO ${APP_ROLE_NAME}`);
  }
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") return;
    throw err;
  }
  await applyAllUpAndCreateAppRole(env);
});

afterAll(async () => {
  if (env) await stopPgEnv(env);
});

// RTV-21 completed A2 and C2 (spec 044 §14.5), so this build declares support. The cases below pass
// `false`: what a release without it does, and what stays true if the declaration is ever withdrawn.
it("this build declares pricing support", () => {
  expect(BUILD_SUPPORTS_PRICING_AUTHORITY).toBe(true);
});

it("checks nothing without a database URL", async () => {
  await expect(assertPricingAuthoritySupported(undefined, false)).resolves.toEqual({ outcome: "no_database_url", tenants: 0 });
});

describe("against a migrated database", () => {
  it("starts on a fresh install with no tenants", async () => {
    if (skip()) return;
    await expect(assertPricingAuthoritySupported(appUrl(), false)).resolves.toEqual({ outcome: "checked", tenants: 0 });
  });

  it("refuses without the table grant even when there are no tenants", async () => {
    if (skip()) return;
    await expectRefusalWithoutGrant();
  });

  describe("with tenants", () => {
    beforeAll(async () => {
      if (skip()) return;
      await pg().admin.query(
        `INSERT INTO tenants (id, slug, name, deleted_at) VALUES
           ($1, 'rtv21-1', 'T1', NULL), ($2, 'rtv21-2', 'T2', NULL), ($3, 'rtv21-3', 'T3', now())`,
        [T1, T2, DELETED],
      );
    });

    afterEach(async () => {
      if (skip()) return;
      await pg().admin.query(`UPDATE tenant_pricing_authority SET authority = 'legacy'`);
    });

    it("starts when every tenant is legacy, and counts them all", async () => {
      if (skip()) return;
      await expect(assertPricingAuthoritySupported(appUrl(), false)).resolves.toEqual({ outcome: "checked", tenants: 3 });
    });

    it.each(["pricing", "cutover_in_progress"])("refuses when one tenant is %s, naming only that tenant", async (authority) => {
      if (skip()) return;
      await setAuthority(T2, authority);
      const attempt = assertPricingAuthoritySupported(appUrl(), false);
      await expect(attempt).rejects.toThrow(`1 of 3 tenants are not on legacy: ${T2}=${authority}. `);
    });

    it("refuses for a deleted tenant's row too (any row, spec 044 §14.5)", async () => {
      if (skip()) return;
      await setAuthority(DELETED, "pricing");
      await expect(assertPricingAuthoritySupported(appUrl(), false)).rejects.toThrow(`${DELETED}=pricing`);
    });

    it("a build that declares pricing support starts with a pricing row", async () => {
      if (skip()) return;
      await setAuthority(T1, "pricing");
      await expect(assertPricingAuthoritySupported(appUrl(), true)).resolves.toEqual({
        outcome: "build_supports_pricing",
        tenants: 3,
      });
    });

    it("refuses when a tenant's row cannot be seen", async () => {
      if (skip()) return;
      await pg().admin.query(`DELETE FROM tenant_pricing_authority WHERE tenant_id = $1`, [T1]);
      try {
        await expect(assertPricingAuthoritySupported(appUrl(), false)).rejects.toThrow(`${T1}=missing`);
      } finally {
        await pg().admin.query(`INSERT INTO tenant_pricing_authority (tenant_id) VALUES ($1)`, [T1]);
      }
    });

    it("a build that declares pricing support still refuses a row it cannot see", async () => {
      if (skip()) return;
      await pg().admin.query(`DELETE FROM tenant_pricing_authority WHERE tenant_id = $1`, [T1]);
      try {
        await expect(assertPricingAuthoritySupported(appUrl(), true)).rejects.toThrow(/no visible authority row/);
      } finally {
        await pg().admin.query(`INSERT INTO tenant_pricing_authority (tenant_id) VALUES ($1)`, [T1]);
      }
    });

    it("refuses, naming the grant script, when the role may not read the table", async () => {
      if (skip()) return;
      await expectRefusalWithoutGrant();
    });

    it("leaves no connection behind", async () => {
      if (skip()) return;
      await assertPricingAuthoritySupported(appUrl(), false);
      // `pool.end()` can resolve just before Postgres removes the backend.
      const deadline = Date.now() + 5_000;
      let open: number | undefined;
      do {
        const r = await pg().admin.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1`,
          [APP_ROLE_NAME],
        );
        open = r.rows[0]?.n;
        if (open !== 0) await new Promise((resolve) => setTimeout(resolve, 50));
      } while (open !== 0 && Date.now() < deadline);
      expect(open).toBe(0);
    });
  });
});

it("refuses on an unmigrated database, naming migrate", async () => {
  if (skip()) return;
  await pg().admin.query(`CREATE DATABASE rtv21_empty`);
  await expect(assertPricingAuthoritySupported(appUrl("rtv21_empty"), false)).rejects.toThrow(/does not exist.*migrate up/);
});
