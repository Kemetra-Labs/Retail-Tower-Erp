/**
 * RT-1694 — what a `tenant.provision` offer needs from the tenant VAT switch, declared by erp-provisioning (an
 * inverted port, as `STORE_PRICING_LIFECYCLE`, RT-1525). The switch module reads this module's site facts
 * (`index.ts`), so erp-provisioning may not import it back (RT-1454 cycle): `tenant-vat-setting` implements this
 * interface and provides the token from a `@Global()` module that only the composition root imports.
 *
 * Runs on the CALLER's client, already pointed at the tenant (`pointAtTenant`), so the tenant read policy of
 * `tenant_vat_setting_revisions` bounds it.
 */
import type { PoolClient } from "pg";

export const TENANT_VAT_SOURCE = "TENANT_VAT_SOURCE";

/** The tenant's VAT value now: its latest revision, or the default (`false`, no revision) when it has none. */
export interface TenantVatValue {
  readonly vatRegistered: boolean;
  readonly revisionId: string | null;
}

export interface TenantVatSource {
  latest(client: Pick<PoolClient, "query">, tenantId: string): Promise<TenantVatValue>;
}
