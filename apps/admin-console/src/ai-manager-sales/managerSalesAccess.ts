/**
 * RT-1541 / RT-1641: who sees the Manager Sales Ask/Explain panel.
 *
 * Two gates, both UX only: the server stays the authority (RT-1538: a role outside the list, a
 * platform admin and an out-of-scope store all get the same non-disclosing 404). The panel is
 * shown only when
 *   1. the server's own AI entitlements read (`consoleGetTenantAiEntitlements`, RT-662) reports
 *      the feature `ai.manager_sales.ask_explain` as `available` for the active tenant. That
 *      answer already folds in the system kill switch, the tenant's entitlement and the owner's
 *      opt-out, so the panel stays hidden everywhere no tenant is entitled. RT-1641 replaced the
 *      build-time rollout flag with it: the Console release artifact is environment-neutral
 *      (one signed build for every environment), so a build-time flag could not differ between
 *      the lab and production. AND
 *   2. the signed-in role is owner, tenant_admin or store_manager, AND the user is not a platform
 *      admin. The Console otherwise shows a platform admin what an owner sees (RT-1468,
 *      `roleCodeOf`), so this gate reads the platform-admin fact itself instead of `roleCodeOf`:
 *      the contract refuses a platform admin on this surface (AD-AI-ENT-001 D-6).
 */
import { isPlatformAdminRole } from "@/context/effectiveRole";

export const MANAGER_SALES_ROLES: readonly string[] = ["owner", "tenant_admin", "store_manager"];

/** The feature the panel asks for (RT-1526; Backend-Core `MSX_FEATURE_ID`). */
export const MANAGER_SALES_FEATURE_ID = "ai.manager_sales.ask_explain";

/** One feature row of either entitlements view (full or minimal): only these two fields are read. */
interface FeatureRow {
  featureId?: unknown;
  availability?: unknown;
}

/**
 * Whether the server's entitlements view says the feature is available. Anything else (no view,
 * an unexpected body, the feature missing or `unavailable`) is no.
 */
export function isManagerSalesAvailable(view: unknown): boolean {
  const features = (view as { features?: unknown } | null | undefined)?.features;
  if (!Array.isArray(features)) return false;
  return features.some(
    (f: FeatureRow | null) =>
      f?.featureId === MANAGER_SALES_FEATURE_ID && f?.availability === "available",
  );
}

interface AccessContext {
  user?: { is_platform_admin?: boolean } | null;
  active_tenant?: { id?: string } | null;
  active_role_code?: string | null;
}

/**
 * The membership role that may see the panel, or null. A platform admin never gets it, whatever
 * their membership role.
 */
export function managerSalesRoleOf(context: AccessContext | null | undefined): string | null {
  if (context?.user?.is_platform_admin === true || isPlatformAdminRole(context)) return null;
  const role = context?.active_role_code ?? "";
  return MANAGER_SALES_ROLES.includes(role) ? role : null;
}
