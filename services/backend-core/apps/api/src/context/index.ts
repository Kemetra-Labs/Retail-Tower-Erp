/**
 * The `context` module's port (RT-1453 module boundaries). Other modules import from here, not
 * from the files inside. RT-1470 opens it with the effective caller role; RT-1312 adds what a
 * store-scoped Console route needs: the tenant-context guard and request type, and the caller's
 * store scope (RT-193) with the membership repository that resolves it.
 */
export { consoleSession } from "./console-session";
export {
  PLATFORM_ADMIN_EFFECTIVE_ROLE,
  effectiveRoleCode,
  findCallerRoleCode,
  isSessionPlatformAdminContext,
} from "./effective-role";
export { MembershipRepository } from "./membership.repository";
// RT-1837: `inStoreScope` checks a requested store against the caller's scope (the cashier exception summary).
export { callerStoreScope, inStoreScope, scopeStoreIds } from "./operator-store-scope";
export { resolveStoreScope } from "./store-scope";
export type { StoreScope } from "./store-scope";
// RTV-58: who is told about support access to a shop.
export { supportAlertRecipients, supportRequestRecipients, type SupportNoticeRecipient } from "./support-notice-recipients";
export { TenantContextGuard } from "./tenant-context.guard";
// RTV-97 / RTV-113: company-wide writes need access to every store.
export { AllStoreAccessGuard } from "./all-store-access.guard";
export type { ResolvedContext, TenantContextRequest } from "./types";
