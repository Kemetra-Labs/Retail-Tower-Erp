/**
 * The `ai-entitlements` module's port (RT-1453 module boundaries). RT-1641 opens it for the
 * lab-only `lab-fixtures ai-grant` command, RTV-62 for the `ai-plan` operator command: the
 * platform-admin revision service (RT-664), built on the caller's pool. The service keeps every rule: platform-admin actor only, the target tenant's
 * RLS context with the platform flag, the catalogue checks, optimistic concurrency and the audit row.
 */
import type { Pool } from "pg";

import { MembershipRepository } from "../context";
import { AiEntitlementGrants } from "./entitlement-grants";

export { AiEntitlementGrants } from "./entitlement-grants";
export type { CurrentRevision, RevisionInput } from "./entitlement-grants";

/** The revision service outside Nest (a CLI): same class, same repositories, the caller's pool. */
export function platformEntitlementGrants(pool: Pool): AiEntitlementGrants {
  return new AiEntitlementGrants(pool, new MembershipRepository(pool));
}

// RT-1700: the AI principal rule (session or `ai_operator`) shared by the AI Gateway, and the entitlement check the
// cashier AI session mint runs for the POS cashier features.
export {
  aiPrincipalOf,
  POS_CASHIER_AI_CAPABILITIES,
  POS_CASHIER_AI_FEATURES,
  type AiPrincipalKind,
} from "./ai-principal";
export { AiEntitlementChecker } from "./entitlement-checker";
export type { AiCheckDenyReason } from "./entitlement.types";
