/**
 * RT-1694 — the provisioning facts the tenant VAT switch needs for its apply status, read on the CALLER's client in
 * the caller's tenant context (the tenant read policy of `erp_provisioning_request`): whether the tenant's site was
 * provisioned (a succeeded `tenant.provision`) and the requests that carried a given revision to the site.
 */
import type { PoolClient } from "pg";

export interface VatCarrier {
  readonly status: string;
  readonly terminalAt: Date | null;
  readonly lastErrorClass: string | null;
  readonly createdAt: Date;
}

export interface ProvisionedSite {
  readonly provisioned: boolean;
  readonly provisionedAt: Date | null;
}

export async function readProvisionedSite(client: Pick<PoolClient, "query">, tenantId: string): Promise<ProvisionedSite> {
  const r = await client.query<{ provisioned_at: Date | null; provisioned: boolean }>(
    `SELECT max(terminal_at) AS provisioned_at, count(*) > 0 AS provisioned FROM erp_provisioning_request
      WHERE tenant_id = $1::uuid AND kind = 'tenant.provision' AND status = 'succeeded'`,
    [tenantId],
  );
  const row = r.rows[0];
  return { provisioned: row?.provisioned ?? false, provisionedAt: row?.provisioned_at ?? null };
}

export async function readVatCarriers(
  client: Pick<PoolClient, "query">,
  tenantId: string,
  revisionId: string,
): Promise<VatCarrier[]> {
  const r = await client.query<{ status: string; terminal_at: Date | null; last_error_class: string | null; created_at: Date }>(
    `SELECT status, terminal_at, last_error_class, created_at FROM erp_provisioning_request
      WHERE tenant_id = $1::uuid AND vat_revision_id = $2::uuid`,
    [tenantId, revisionId],
  );
  return r.rows.map((c) => ({
    status: c.status,
    terminalAt: c.terminal_at,
    lastErrorClass: c.last_error_class,
    createdAt: c.created_at,
  }));
}
