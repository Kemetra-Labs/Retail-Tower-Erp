/**
 * The `erp-provisioning` module's port (RT-1453 module boundaries). Other modules import from here, not from the
 * files inside.
 *
 * RT-1694: the site facts of the tenant VAT switch's apply status, and the inverted port the switch implements so a
 * `tenant.provision` offer carries the tenant's VAT value.
 */
export { readProvisionedSite, readVatCarriers } from "./vat-site-facts.port";
export type { VatCarrier } from "./vat-site-facts.port";
export { TENANT_VAT_SOURCE } from "./tenant-vat-source.port";
export type { TenantLatestRevision, TenantVatSource, TenantVatValue } from "./tenant-vat-source.port";
