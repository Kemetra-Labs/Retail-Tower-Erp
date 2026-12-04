/**
 * RT-1694 — whether the tenant has a registration adopted by the provisioner (RT-1557: a site provisioned outside
 * the feed and adopted, `managed_by = 'provisioner'` with its host label). Read on the CALLER's client in the
 * caller's tenant context.
 */
import type { PoolClient } from "pg";

export async function hasAdoptedProvisionerRegistration(client: Pick<PoolClient, "query">, tenantId: string): Promise<boolean> {
  const r = await client.query<{ adopted: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM connector_registration
       WHERE tenant_id = $1::uuid AND managed_by = 'provisioner' AND provisioner_host_label IS NOT NULL) AS adopted`,
    [tenantId],
  );
  return r.rows[0]?.adopted ?? false;
}

/** RT-1694 — an enabled registration managed by the provisioner: the site binding a `tenant.vat.apply` is routed by. */
interface ProvisionerSiteBinding {
  readonly registrationId: string;
  readonly erpnextSiteRef: string;
  /** The adopted registration's provisioner host (RT-1557); null on a registration the feed provisioned. */
  readonly provisionerHostLabel: string | null;
}

/** The tenant's enabled provisioner-managed registrations, oldest first. Read on the CALLER's client in the tenant's context. */
export async function readProvisionerSiteBindings(
  client: Pick<PoolClient, "query">,
  tenantId: string,
): Promise<ProvisionerSiteBinding[]> {
  const r = await client.query<{ id: string; erpnext_site_ref: string; provisioner_host_label: string | null }>(
    `SELECT id, erpnext_site_ref, provisioner_host_label FROM connector_registration
      WHERE tenant_id = $1::uuid AND managed_by = 'provisioner' AND disabled_at IS NULL
      ORDER BY created_at, id`,
    [tenantId],
  );
  return r.rows.map((b) => ({ registrationId: b.id, erpnextSiteRef: b.erpnext_site_ref, provisionerHostLabel: b.provisioner_host_label }));
}
