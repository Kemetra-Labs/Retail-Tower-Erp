/**
 * RT-1694 — what a `tenant.provision` offer needs from the tenant VAT switch, declared by erp-provisioning (an
 * inverted port, as `STORE_PRICING_LIFECYCLE`, RT-1525). The switch module reads this module's site facts
 * (`index.ts`), so erp-provisioning may not import it back (RT-1454 cycle): `tenant-vat-setting` implements this
 * interface and provides the token from a `@Global()` module that only the composition root imports.
 *
 * Runs on the CALLER's client, already pointed at the tenant (`pointAtTenant`), so the tenant read policy of
 * `tenant_vat_setting_revisions` bounds it (`latestPerTenant` excepted: the platform read policy).
 */
import type { PoolClient } from "pg";

export const TENANT_VAT_SOURCE = "TENANT_VAT_SOURCE";

/** The tenant's VAT value now: its latest revision, or the default (`false`, no revision) when it has none. */
export interface TenantVatValue {
  readonly vatRegistered: boolean;
  readonly revisionId: string | null;
}

/** A tenant's latest revision (a tenant with no revision has none). */
export interface TenantLatestRevision {
  readonly tenantId: string;
  readonly revisionId: string;
  readonly vatRegistered: boolean;
}

export interface TenantVatSource {
  latest(client: Pick<PoolClient, "query">, tenantId: string): Promise<TenantVatValue>;
  /**
   * RT-1694 (`tenant.vat.apply`): the transaction-scoped lock that serialises the tenant's revision publishes, so a
   * request is created against a latest revision no publish can overtake inside the transaction.
   */
  lock(client: Pick<PoolClient, "query">, tenantId: string): Promise<void>;
  /** RT-1694: every tenant's latest revision, cross-tenant: the caller runs in the platform-admin context. */
  latestPerTenant(client: Pick<PoolClient, "query">): Promise<TenantLatestRevision[]>;
}
