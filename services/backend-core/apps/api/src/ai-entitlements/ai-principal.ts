/**
 * The AI principal check shared by the AI Gateway's `authorizeScope` and `AiEntitlementChecker` (AD-AI-ENT-001
 * layers 2-4; RT-1700, RT-1645 §8 and §9).
 *
 * Two principal kinds may consume a tenant AI feature, each only for its own feature set:
 *
 *   - `session`: a human cookie session member, never a platform admin (D-6), for every feature EXCEPT the POS
 *     cashier features. A cookie session can never call a cashier feature.
 *   - `ai_operator`: a cashier acting through a live AI operator session on a POS (`AiOperatorAuthGuard`), ONLY for
 *     the static `POS_CASHIER_AI_FEATURES`, and ONLY for exactly the device's store.
 *
 * Every other context (a token principal, a platform admin, a missing tenant or user) is `not_authorized`. Store
 * scope follows D-4: refuse, never narrow.
 */
import { resolveStoreScope, type ResolvedContext } from "../context";

/** The roles that hold a capability; the cashier role is `store_staff` (RT-1645 O-3). */
type CapabilityRoles = readonly "store_staff"[];

/**
 * RT-1645 §9 (O-3: `store_staff` only): the `ai.cashier_<skill>:perform` capability of each POS cashier AI feature,
 * granted to `store_staff` through the `ai_operator` principal only. The `ai_operator` principal exists only for a
 * cashier whose admission and `store_staff` eligibility are re-checked live on every call, so holding the principal
 * is holding the role. No `owner`, `tenant_admin` or `store_manager` path reaches these capabilities, and no
 * `ai.manager_*` or Console feature is reachable by `ai_operator`.
 */
export const POS_CASHIER_AI_CAPABILITIES: Readonly<Record<string, CapabilityRoles>> = Object.freeze({
  "ai.cashier_copilot.ask:perform": ["store_staff"],
});

/** The repo-owned POS cashier AI features (feature id = capability without `:perform`). */
export const POS_CASHIER_AI_FEATURES: ReadonlySet<string> = new Set(
  Object.keys(POS_CASHIER_AI_CAPABILITIES).map((capability) => capability.replace(/:perform$/, "")),
);

export type AiPrincipalKind = "session" | "ai_operator";

export interface AiPrincipal {
  readonly kind: AiPrincipalKind;
  readonly tenantId: string;
  readonly userId: string;
}

export type AiPrincipalRefusal = "not_authorized" | "store_out_of_scope";

function principalKind(ctx: ResolvedContext, featureId: string): AiPrincipalKind | null {
  if (ctx.isPlatformAdmin) return null;
  const cashierFeature = POS_CASHIER_AI_FEATURES.has(featureId);
  if (ctx.source === "session") return cashierFeature ? null : "session";
  if (ctx.source === "ai_operator") return cashierFeature ? "ai_operator" : null;
  return null;
}

/**
 * D-4 store scope. A session needs tenant-wide access for an empty request and access to every listed store
 * otherwise. An `ai_operator` may name exactly its device's store, nothing more and nothing less.
 */
function coversStores(ctx: ResolvedContext, kind: AiPrincipalKind, storeIds: readonly string[]): boolean {
  if (kind === "ai_operator") return ctx.storeId !== null && storeIds.length === 1 && storeIds[0] === ctx.storeId;
  const allowed = resolveStoreScope(ctx);
  if (allowed.kind === "tenant") return true;
  return storeIds.length > 0 && storeIds.every((storeId) => allowed.storeIds.includes(storeId));
}

export function aiPrincipalOf(
  ctx: ResolvedContext,
  featureId: string,
  storeIds: readonly string[],
): AiPrincipal | { readonly refusal: AiPrincipalRefusal } {
  const kind = principalKind(ctx, featureId);
  if (kind === null || ctx.userId === null || ctx.tenantId === null) return { refusal: "not_authorized" };
  if (!coversStores(ctx, kind, storeIds)) return { refusal: "store_out_of_scope" };
  return { kind, tenantId: ctx.tenantId, userId: ctx.userId };
}
