/**
 * The tenants module's public port (RT-1453 port convention). Other modules import from here, not from the files
 * inside. RT-1691: the tenant's currency, for purchasing.
 */
export { tenantCurrencyCode } from "./tenant-currency";
