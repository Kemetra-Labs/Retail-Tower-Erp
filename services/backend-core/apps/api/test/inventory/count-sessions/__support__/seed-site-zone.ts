/**
 * RTV-44: a count is cut and approved only while the ERPNext site's zone is known and equals the store's. The fixture
 * stores are on the default `UTC`; this makes the Connector have reported `UTC` for a long time. `reported_at` lies ahead
 * so a long suite never goes stale.
 */
import type { InventoryStoreDirectory } from '../../../../src/inventory/inventory-store-directory.port';
import { liveAndNamedStores, lockStoreZone, stockHoldingStoreIds, stockHoldingStoreProfiles } from '../../../../src/stores';
import type { PgTestEnv } from '../../../_helpers/postgres-container';

type Admin = PgTestEnv['admin'];

/** Set what the tenant's Connector reported about its site; `zone` null = it never reported one. */
export async function reportSiteZone(
  admin: Admin,
  tenantId: string,
  actorId: string,
  zone: string | null,
  at: { readonly reportedAgo?: string; readonly sinceAgo?: string } = {},
): Promise<void> {
  await admin.query(`DELETE FROM connector_registration WHERE tenant_id = $1 AND display_name = 'site-zone fixture'`, [tenantId]);
  await admin.query(`INSERT INTO users (id, email) VALUES ($1, 'site-zone-actor@fixture.invalid') ON CONFLICT DO NOTHING`, [actorId]);
  const reg = await admin.query(
    `INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by)
     VALUES (gen_random_uuid(), $1, 'site-zone fixture', 'erp.fixture.invalid', 'pilot', $2) RETURNING id`,
    [tenantId, actorId],
  );
  await admin.query(
    `INSERT INTO connector_health (id, tenant_id, connector_registration_id, last_seen_at, site_timezone,
                                   site_timezone_reported_at, site_timezone_since)
     VALUES (gen_random_uuid(), $1, $2, now() + interval '1 day', $3::text,
             CASE WHEN $3::text IS NOT NULL THEN now() - $4::interval END,
             CASE WHEN $3::text IS NOT NULL THEN now() - $5::interval END)`,
    [tenantId, reg.rows[0].id, zone, at.reportedAgo ?? '-1 day', at.sinceAgo ?? '1 year'],
  );
}

/** The real store directory, as `InventoryStoreDirectoryModule` provides it. */
export const inventoryStoreDirectory: InventoryStoreDirectory = {
  liveAndNamedStores,
  lockStoreZone,
  stockHoldingStoreIds,
  stockHoldingStoreProfiles,
};
