/**
 * RTV-21 (C1) — the R2 startup guard of the pricing cutover (spec 044 §8.2 R2, §14.5 C).
 *
 * The API and the worker refuse to start when any tenant's `tenant_pricing_authority` row is not
 * `legacy`, `cutover_in_progress` included, unless this build declares full pricing support. A
 * build that declares it still reads every row, and refuses a missing one. A
 * rollback from a cutover release to a build without the device readiness gate would otherwise
 * start and serve unready devices.
 *
 * The table is FORCE RLS with a tenant-only policy, and the runtime role has no BYPASSRLS: one
 * unpinned query would see no row and pass silently. So the guard lists every tenant id (any
 * status) and reads each row under that tenant's own pin. A tenant whose row cannot be seen is a
 * refusal, never a pass: migration 0132 gives every tenant a row, so its absence means corruption
 * or a broken pin. A database error refuses too.
 *
 * It uses its own short-lived connection because it runs before Nest creates any provider.
 */
import { Pool } from "pg";

import { runWithTenantContext } from "../middleware/tenant-context";
import { listAllTenantIds } from "./all-tenant-ids";

/**
 * Whether this build can serve a tenant that is not on `legacy`. A property of the code, so never
 * an environment variable. Only the change that completes A2 and C2 (spec 044 §14.5) sets it true.
 */
export const BUILD_SUPPORTS_PRICING_AUTHORITY: boolean = true;

const TIMEOUT_MS = 10_000;
const MAX_LISTED = 20;

export interface PricingGuardResult {
  /**
   * `checked`: every tenant is `legacy`. `build_supports_pricing`: every tenant has a row, whatever it
   * says. `no_database_url`: no query ran.
   */
  readonly outcome: "checked" | "build_supports_pricing" | "no_database_url";
  readonly tenants: number;
}

/**
 * Throws unless this build may run against the database. Without a `databaseUrl` it checks nothing:
 * the pool factories of each app decide whether a missing URL is allowed.
 */
export async function assertPricingAuthoritySupported(
  databaseUrl: string | undefined,
  buildSupportsPricing: boolean = BUILD_SUPPORTS_PRICING_AUTHORITY,
): Promise<PricingGuardResult> {
  if (!databaseUrl) return { outcome: "no_database_url", tenants: 0 };

  let authorities: ReadonlyMap<string, string>;
  try {
    authorities = await readAuthorities(databaseUrl);
  } catch (err) {
    throw new Error(
      `pricing startup guard: could not read tenant_pricing_authority (${err instanceof Error ? err.message : String(err)}). ` +
        "Check that the database is reachable, that `migrate up` ran, and that the domain role has the grants of " +
        "docs/operations/sql/pricing-authority-domain-grants.sql",
      { cause: err },
    );
  }

  const unsupported = (authority: string) => (buildSupportsPricing ? authority === "missing" : authority !== "legacy");
  const refused = [...authorities].filter(([, authority]) => unsupported(authority));
  if (refused.length > 0) {
    const listed = refused.slice(0, MAX_LISTED).map(([id, authority]) => `${id}=${authority}`);
    const more = refused.length > MAX_LISTED ? ` and ${refused.length - MAX_LISTED} more` : "";
    if (buildSupportsPricing) {
      throw new Error(
        `pricing startup guard: ${refused.length} of ${authorities.size} tenants have no visible authority row: ` +
          `${listed.join(", ")}${more}. It is corruption or a broken tenant pin: restore it before starting`,
      );
    }
    throw new Error(
      `pricing startup guard: this build does not support pricing authority, and ${refused.length} of ` +
        `${authorities.size} tenants are not on legacy: ${listed.join(", ")}${more}. Start a release that ` +
        "supports pricing; to go back to this one, first return every tenant to legacy with that release's " +
        "rollback (spec 044 §8.2 R1, R2). A `missing` row is corruption: restore it before starting",
    );
  }
  return { outcome: buildSupportsPricing ? "build_supports_pricing" : "checked", tenants: authorities.size };
}

/** Every tenant's authority, `missing` when its row is not visible under its own pin. */
async function readAuthorities(databaseUrl: string): Promise<Map<string, string>> {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: TIMEOUT_MS,
    statement_timeout: TIMEOUT_MS,
    query_timeout: TIMEOUT_MS,
  });
  // An idle connection that drops emits `error` on the pool; the next query reports it.
  pool.on("error", () => undefined);
  try {
    // The table must exist and be readable even when there is no tenant to check yet.
    await pool.query(`SELECT 1 FROM tenant_pricing_authority LIMIT 1`);
    const authorities = new Map<string, string>();
    for (const tenantId of await listAllTenantIds(pool)) {
      const row = await runWithTenantContext(pool, { tenantId, isPlatformAdmin: false }, async (client) => {
        const r = await client.query<{ authority: string }>(
          `SELECT authority FROM tenant_pricing_authority WHERE tenant_id = $1::uuid`,
          [tenantId],
        );
        return r.rows[0];
      });
      authorities.set(tenantId, row?.authority ?? "missing");
    }
    return authorities;
  } finally {
    await pool.end();
  }
}

/**
 * RTV-21: the `application_name` every API and worker connection of a release that understands the
 * `pricing` authority carries. A cutover refuses while a runtime-role connection has another name.
 */
export const PRICING_RUNTIME_APPLICATION_NAME = "rt-pricing-capable";
