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
