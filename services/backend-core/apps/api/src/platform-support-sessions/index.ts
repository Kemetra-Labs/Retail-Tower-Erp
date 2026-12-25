/**
 * The `platform-support-sessions` module's port (RT-1453 module boundaries). It exposes only what a
 * tenant's suspension, reactivation and deletion need: ending that tenant's open support access, and telling
 * the shop about a suspension (RTV-58); and what `memberships` needs to invite a first owner or restore a lost one (RTV-58).
 */
export { staffRecoveryBodies, type OwnerRecoveryBody } from "./owner-recovery.bodies";
export {
  acceptOwnerRecovery,
  completeOwnerRecovery,
  endOwnerRecovery,
  endOwnerRecoveryOfTenant,
  endReasonNow,
  listOwnerRecoveries,
  lockOwnerRecovery,
  ownerRecoveryTable,
  staffActor,
  startOwnerRecovery,
  tryEndOwnerRecoveryOfTenant,
  type OwnerRecoveryRecord,
} from "./owner-recovery.store";
export { isClosed, recoveryClosed, recoveryUnavailable, requireOwnerRecovery } from "./shop-owner-recovery.service";
export { StaffCaller } from "./staff-caller";
export { withStaffTenantCtx } from "./support-session.lifecycle";
export { TICKET_REF_PATTERN } from "./dto";
export { hasShownName } from "./support-access.bodies";
export { boundedText } from "./support-access.dto";
export { SupportNoticeLiveness, type KeyReader } from "./support-notice.liveness";
export { endGrantsOfTenant, tryEndGrantsOfTenant } from "./support-access.store";
export { tryNotifySuspension } from "./support-notice.store";
