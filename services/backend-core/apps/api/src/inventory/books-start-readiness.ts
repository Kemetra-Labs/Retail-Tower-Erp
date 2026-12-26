/**
 * RTV-81: what the books start date needs from `inventory`, on the caller's client (its transaction and RLS context stay
 * in force).
 */
import type { PoolClient } from 'pg';

import { readSiteZone, zonesMatching } from './count-sessions/count-timezone';

/**
 * Take the tenant's inventory settings lock exclusively: switching sale effects or tracked selling on waits for the
 * caller. Lock order: after the purchasing settings lock and the posting feed sequence lock.
 */
export async function lockInventorySettingsExclusive(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('tenant_inventory_settings:' || $1::text, 0))`, [tenantId]);
}

/** Whether sale effects were ever activated or tracked selling is switched on (whatever its deployment gate says). */
export async function stockEffectSwitches(
  client: PoolClient,
  tenantId: string,
): Promise<{ readonly saleEffects: boolean; readonly trackedSelling: boolean }> {
  const r = await client.query<{ effects: boolean; tracked: boolean }>(
    `SELECT sale_effects_activated_at IS NOT NULL AS effects, tracked_selling_enabled AS tracked
       FROM tenant_inventory_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  return { saleEffects: r.rows[0]?.effects === true, trackedSelling: r.rows[0]?.tracked === true };
}

/** Whether every zone keeps the ERPNext site's local time now; false while the site's zone is not known (fail closed). */
export async function zonesMatchErpSite(client: PoolClient, tenantId: string, zones: readonly string[]): Promise<boolean> {
  const { now, site } = await readSiteZone(client, tenantId);
  if (site.status !== 'known') return false;
  const matching = await zonesMatching(client, zones, site.name, now);
  return zones.every((zone) => matching.has(zone));
}

/** RTV-127: whether any product has a quantity on hand (or a negative balance) in any store of the tenant. */
export async function hasStockOnHand(client: Pick<PoolClient, "query">, tenantId: string): Promise<boolean> {
  const r = await client.query<{ found: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM stock_movements WHERE tenant_id = $1
                     GROUP BY store_id, tenant_product_ref HAVING sum(quantity) <> 0) AS found`,
    [tenantId],
  );
  return r.rows[0]?.found === true;
}
