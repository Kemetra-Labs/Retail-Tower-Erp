/**
 * The `platform-support-sessions` module's port (RT-1453 module boundaries). It exposes only what a
 * tenant's suspension, reactivation and deletion need: ending that tenant's open support access (RTV-58).
 */
export { endGrantsOfTenant, tryEndGrantsOfTenant } from "./support-access.store";
