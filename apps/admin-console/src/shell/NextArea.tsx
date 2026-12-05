/**
 * RT-1717: the composition of the VNext shell (`/next`). It is the only place where the VNext
 * presentation meets the legacy application:
 *
 *  - ONE gate: the same `ProtectedGate` the legacy shell uses (loading, session lost → /signin with
 *    the return path, rate limit, NoAccess, scope gate), so sign-in recovery, 429 handling and
 *    tenant selection behave exactly as before.
 *  - Off by default, owner-only (owner decisions 2026-12-05): the preview exists only in a build
 *    that enables it, and then renders only for an actual tenant owner (the membership role, never
 *    the platform-admin rendering rule). This is a rendering restriction, not authorization:
 *    Backend-Core still decides every request, and nothing here grants a role anything.
 *  - One scope: the same `useScopeChange` (unsaved-work confirmation, then the server switch), the
 *    same store list and the same `scopeMenuStores` narrowing the legacy switcher uses.
 *  - Permissions are the existing ones: the destinations a role can open come from `tenantNav` /
 *    `navigatorNav`; VNext offers a workspace only when one of the screens it replaces is openable.
 */
import { RateLimitBanner } from "@/components/RateLimitBanner";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { isPlatformAdminRole, roleCodeOf } from "@/context/effectiveRole";
import { roleKey, useT } from "@/i18n";
import type { ScopeStores, VNextAdapter } from "@/next";
import {
  SupportSessionBarSlot,
  SupportSessionBoundary,
} from "@/platform/session/SupportSessionBoundary";
import { useSupportSession } from "@/platform/session/useSupportSession";
import { useStoreList } from "@/stores/useStoreQueries";
import { trackedSellingOn } from "@/tracked-selling/trackedSellingLogic";
import { useTrackedSellingQuery } from "@/tracked-selling/useTrackedSelling";
import { useTrackingSummary } from "@/tracking/useTracking";
import { useMemo } from "react";
import { Navigate } from "react-router";
import { AccessLimitedBanner } from "./AccessLimitedBanner";
import { type GateReady, ProtectedGate } from "./ProtectedGate";
import { lazyPage } from "./lazyPage";
import { navigatorNav } from "./nav-model";
import { scopeMenuStores } from "./scope-stores";
import { useScopeChange } from "./useScopeChange";

/** The only role that sees the VNext preview for now (owner decision 2026-12-05). */
export const NEXT_PREVIEW_ROLE = "owner";

/**
 * VNext preview switch (RT-1717, owner decision 2026-12-05): `/next` is OFF by default and exists
 * only in a build made with `VITE_VNEXT_PREVIEW=on`. Any other value, or none (every committed
 * config), leaves it off, and the build then behaves exactly as it did before VNext.
 */
export const nextPreviewEnabled = (): boolean => import.meta.env.VITE_VNEXT_PREVIEW === "on";

/**
 * Actual tenant owners only (owner decision 2026-12-05): the membership role the server reports
 * for the open organization. Platform-admin status alone grants nothing here, so the "a platform
 * admin counts as owner" rendering rule of `roleCodeOf` does not apply to this preview. A platform
 * admin who is truly an owner of the open organization is an owner like anyone else.
 */
export function canSeeNextPreview(context: Parameters<typeof roleCodeOf>[0]): boolean {
  return context?.active_role_code === NEXT_PREVIEW_ROLE;
}

/** The scope popover's store list: loads when the popover mounts, narrowed to the caller's grant. */
function useStores(): ScopeStores {
  const { context } = useActiveContextValue();
  const tenant = context?.active_tenant;
  const { result, isLoading, isError, refetch } = useStoreList(tenant?.id ?? null);
  const membership = context?.memberships?.find((m) => m.tenant_id === tenant?.id);
  const rows = result?.kind === "rows" && Array.isArray(result.rows) ? result.rows : [];
  const listed = scopeMenuStores(rows, membership, context?.active_store);
  const state = result?.kind === "error" || isError ? "error" : isLoading ? "loading" : "ready";
  return { rows: listed, state, retry: refetch };
}

// The VNext module loads on demand (and only ever for the owner), so the legacy bundle path is untouched.
const VNextShell = lazyPage(() => import("@/next"), "VNextShell");

function NextFrame({ ready }: Readonly<{ ready: GateReady }>): React.JSX.Element {
  const t = useT();
  const { context, signOut } = ready;
  const supportSession = useSupportSession();
  const changeScope = useScopeChange();
  const roleCode = roleCodeOf(context);
  const user = context.user;
  // The same server signals the legacy shell feeds the nav model (tracking is shown only when on).
  const hasTrackedProducts = useTrackingSummary(context.active_tenant?.id ?? null, roleCode, true);
  const trackedSelling = useTrackedSellingQuery(
    context.active_tenant?.id ?? null,
    roleCode,
    hasTrackedProducts === true,
  );
  const platformAdmin = user?.is_platform_admin === true;
  const trackedOn = trackedSellingOn(trackedSelling.data);
  const roleLabel = isPlatformAdminRole(context)
    ? t(roleKey("platform_admin"))
    : roleCode
      ? t(roleKey(roleCode))
      : "";

  const groups = useMemo(
    () =>
      navigatorNav(roleCode, { platformAdmin, hasTrackedProducts, trackedSellingOn: trackedOn }),
    [roleCode, platformAdmin, hasTrackedProducts, trackedOn],
  );
  const destinations = useMemo(
    () => groups.flatMap((g) => g.entries.map((e) => ({ label: t(e.label), to: e.to }))),
    [groups, t],
  );
  const allowedPaths = useMemo(() => new Set(destinations.map((d) => d.to)), [destinations]);
  const name = user?.display_name ?? user?.email ?? "";

  const adapter: VNextAdapter = {
    userId: user?.id,
    userName: name,
    userInitial: Array.from(name.trim())[0]?.toUpperCase() ?? "",
    roleLabel,
    tenantName: context.active_tenant?.name ?? "",
    scope: {
      storeId: context.active_store?.id ?? null,
      storeName: context.active_store?.name ?? null,
    },
    allowedPaths,
    destinations,
    useStores,
    changeScope,
    signOut,
    supportBar: <SupportSessionBarSlot controller={supportSession} />,
    banners: (
      <>
        {/* RT-621: any 429 shows above the surface, without blocking it. */}
        <RateLimitBanner />
        <AccessLimitedBanner />
      </>
    ),
    renderSurface: (surface) => (
      <SupportSessionBoundary controller={supportSession}>{surface}</SupportSessionBoundary>
    ),
  };
  // RT-268: the surface is keyed by scope, so a scope change drops what belonged to the old scope.
  const scopeKey = `${context.active_tenant?.id}/${context.active_store?.id ?? "all"}`;
  return <VNextShell adapter={adapter} scopeKey={scopeKey} />;
}

export function NextArea(): React.JSX.Element {
  // Switched off: /next does not exist for anyone, whatever their role.
  if (!nextPreviewEnabled()) return <Navigate to="/" replace />;
  return (
    <ProtectedGate>
      {(ready) =>
        canSeeNextPreview(ready.context) ? (
          <NextFrame ready={ready} />
        ) : (
          // Not the owner: /next does not exist for this person, as for any unknown address.
          <Navigate to="/" replace />
        )
      }
    </ProtectedGate>
  );
}
