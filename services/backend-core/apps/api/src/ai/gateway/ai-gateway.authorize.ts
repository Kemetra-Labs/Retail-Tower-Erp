/**
 * Gateway step 1 — authorize (RT-655, AD-AI-ENT-001 layers 2-4).
 *
 * Proves what a resolved context can prove: a human SESSION principal inside a tenant for every feature except the
 * POS cashier features, or (RT-1700, RT-1645 §8) an `ai_operator` cashier principal for exactly those features and
 * exactly its device's store, and a store scope that covers every requested store (D-4: refuse, never narrow). The
 * rule is `aiPrincipalOf`, shared with the entitlement checker. A session route's role/capability
 * (`ai.<feature>:perform`, layer 3) is enforced by its `@Roles` guard before the gateway; a cashier feature's
 * capability is `POS_CASHIER_AI_CAPABILITIES`.
 */
import { aiPrincipalOf, type AiPrincipalKind } from "../../ai-entitlements";
import type { AiFallbackReason, AiRunScope } from "./ai-gateway.types";

export interface Principal {
  readonly kind: AiPrincipalKind;
  readonly tenantId: string;
  readonly userId: string;
}

export function authorizeScope(scope: AiRunScope, featureId: string): Principal | { readonly reason: AiFallbackReason } {
  const principal = aiPrincipalOf(scope.ctx, featureId, scope.storeIds);
  return "refusal" in principal ? { reason: principal.refusal } : principal;
}
