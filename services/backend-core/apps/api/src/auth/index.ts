/**
 * The `auth` module's port (RT-1453 module boundaries). Other modules import from here, not from
 * the files inside. It exposes only what a Console route needs to be guarded: the human session
 * guards (`DashboardAuthGuard`, and RT-1484 `SessionOnlyAdminGuard`, which also refuses every
 * bearer and checks a write's `Origin`) and the role gate (`@Roles` + `RolesGuard`). RT-1565 adds
 * `usersLiveAt`, the one read of `users` that sale attribution needs, on the caller's client. RT-1577 adds the POS
 * device guard and its route marker (`PosDeviceAuthGuard`, `DeviceBearer`) for a new device-bearer route. RT-1695 adds
 * the POS operator guard (`PosOperatorAuthGuard`) for the lost-demand capture.
 */
export type { AuthedRequest, Principal } from "./auth.guard";
export { DashboardAuthGuard } from "./dashboard-auth.guard";
export { Roles } from "./roles.decorator";
export { RolesGuard } from "./roles.guard";
// RTV-58: whether an owner used the Console since then.
export { SessionRepository } from "./session.repository";
export { SessionOnlyAdminGuard } from "./session-only-admin.guard";
// RTV-58: the names support access shows to the other side, and whether an account is still there.
export { liveUserIds, userDisplayNames } from "./user-display-names";
export { usersLiveAt } from "./users-live-at";
export { PosDeviceAuthGuard } from "./pos-device-auth.guard";
export { PosOperatorAuthGuard } from "./pos-operator-auth.guard";
export { DeviceBearer } from "./route-auth";
// The shared per-IP rate-limit key (IPv6 bucketed by /64) for a public route's own limiter.
export { clientIpIdentifier } from "./public-auth-keys";
// RT-1844: the reviewed envelope / device composite (RT-1229), for capture routes outside sales.
export { CompositePosAuthGuard, type CompositeGate } from "./composite-pos-auth.guard";
// RT-1844: the per-device POS write limit, for capture routes outside sales.
export { PosWriteRateLimitBucket } from "./pos-write-rate-limit.decorator";
export { PosWriteRateLimitGuard } from "./pos-write-rate-limit.guard";
// RTV-42: the Connector's guards, for a new connector feed: its machine bearer, then its registration's environment.
export { ConnectorAuthGuard } from "./connector-auth.guard";
export { ConnectorEnvironmentGuard } from "./connector-environment.guard";
// RTV-119: the credential rows of a Connector's own renewal, on the caller's client.
export {
  connectorCredentialDue,
  issueConnectorRenewal,
  lockConnectorCredentials,
  revokeConnectorCredential,
  type ConnectorCredentialRef,
  type ConnectorRenewalResult,
} from "./connector-credential-renewal";
