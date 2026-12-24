/**
 * The tenants module's public port (RT-1453 port convention). Other modules import from here, not from the files
 * inside. RT-1691: the tenant's currency, for purchasing. RTV-62: its name and status, for the
 * `ai-plan` operator command.
 */
export { tenantCurrencyCode } from "./tenant-currency";
export { tenantNameAndStatus } from "./tenant-label";
