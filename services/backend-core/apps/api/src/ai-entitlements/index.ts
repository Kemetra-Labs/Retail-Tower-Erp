/**
 * The `ai-entitlements` module's port (RT-1453 module boundaries). RT-1641 opens it for the
 * lab-only `lab-fixtures ai-grant` command: the platform-admin revision service (RT-664), built on
 * the caller's pool. The service keeps every rule: platform-admin actor only, the target tenant's
 * RLS context with the platform flag, the catalogue checks, optimistic concurrency and the audit row.
 */
import type { Pool } from "pg";

import { MembershipRepository } from "../context";
import { AiEntitlementGrants } from "./entitlement-grants";

export {
  AiEntitlementGrants,
  EntitlementRevisionConflictError,
  InvalidEntitlementRevisionError,
  NotPlatformAdminError,
} from "./entitlement-grants";
export type { CurrentRevision, PlatformActor, RevisionInput } from "./entitlement-grants";

/** The revision service outside Nest (a CLI): same class, same repositories, the caller's pool. */
export function platformEntitlementGrants(pool: Pool): AiEntitlementGrants {
  return new AiEntitlementGrants(pool, new MembershipRepository(pool));
}
