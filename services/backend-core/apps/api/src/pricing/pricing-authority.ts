/**
 * The tenant's Pricing authority (spec 044 §6.1, 0132): the one row that decides who may write
 * prices and what POS sells from. Shared by the legacy import (which refuses a tenant that is not
 * `legacy`) and the authoring guard (which admits only `pricing`); the sell-path branch reads the
 * same row. The row always exists (0132 seeds it and a tenants trigger inserts it for every new
 * tenant), so a missing row is corruption and every reader fails closed on it, never treats it as
 * `legacy`.
 *
 * Reads run on the caller's client inside the tenant's transaction: the table is FORCE RLS, so a
 * bare pool query without the `app.current_tenant` GUC sees no row. The domain role holds SELECT
 * only (`auth/grants/pricing-authority.grants.ts`); nothing here writes the row.
 */
import type { PoolClient } from "pg";

type Queryable = Pick<PoolClient, "query">;

/** The authority states of `tenant_pricing_authority` (0132 `tenant_pricing_authority_state`). */
export type PricingAuthority = "legacy" | "cutover_in_progress" | "pricing";

/**
 * The tenant's authority, or null when the row is missing (fail closed). Returned as text, not
 * narrowed to {@link PricingAuthority}: a value outside the check constraint's set is corruption a
 * caller must refuse, not a state it may assume.
 */
export async function tenantAuthority(client: Queryable, tenantId: string): Promise<string | null> {
  const r = await client.query<{ authority: string }>(`SELECT authority FROM tenant_pricing_authority WHERE tenant_id = $1::uuid`, [tenantId]);
  return r.rows[0]?.authority ?? null;
}

/** True only when Pricing is the tenant's price authority: the one state that may author Change Sets. */
export function isAuthoringAllowed(authority: string | null): boolean {
  return authority === "pricing";
}
