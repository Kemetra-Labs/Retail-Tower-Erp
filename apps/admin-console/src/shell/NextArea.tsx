/**
 * RT-1717: the composition of the VNext shell (`/next`). It is the only place where the VNext
 * presentation meets the legacy application:
 *
 *  - ONE gate: the same `ProtectedGate` the legacy shell uses (loading, session lost → /signin with
 *    the return path, rate limit, NoAccess, scope gate), so sign-in recovery, 429 handling and
 *    tenant selection behave exactly as before.
 *  - Admission (RT-1750 cutover, 2026-12-11): VNext is in every build except the `off` rollback
 *    build, and renders for the console roles (owner, tenant_admin, store_manager, by `roleCodeOf`,
 *    so a platform admin inside an organization is an owner as in the classic console). This is a rendering restriction, not authorization:
 *    Backend-Core still decides every request, and nothing here grants a role anything. The rule
 *    lives in `landing.ts` (`vnextAdmits`), the same predicate the landing of `/` uses (RT-1726).
 *  - One scope: the same `useScopeChange` (unsaved-work confirmation, then the server switch), the
 *    same store list and the same `scopeMenuStores` narrowing the legacy switcher uses.
 *  - Permissions are the existing ones: the destinations a role can open come from `tenantNav` /
 *    `navigatorNav`; VNext offers a workspace only when one of the screens it replaces is openable.
 */
import { ManagerSalesMount } from "@/ai-manager-sales/ManagerSalesMount";
import { RateLimitBanner } from "@/components/RateLimitBanner";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { isPlatformAdminRole, roleCodeOf, storeAccessOf } from "@/context/effectiveRole";
import { roleKey, useT } from "@/i18n";
import type { ScopeStores, VNextAdapter } from "@/next";
import {
  SupportSessionBarSlot,
  SupportSessionBoundary,
} from "@/platform/session/SupportSessionBoundary";
import { useSupportSession } from "@/platform/session/useSupportSession";
import { OpsAskMount } from "@/sale-sync/ask/OpsAskMount";
import { ShiftAskMount } from "@/shift-closes/ask/ShiftAskMount";
import { useStoreList } from "@/stores/useStoreQueries";
import { trackedSellingOn } from "@/tracked-selling/trackedSellingLogic";
import { useTrackedSellingQuery } from "@/tracked-selling/useTrackedSelling";
import { useTrackingSummary } from "@/tracking/useTracking";
import { useMemo } from "react";
import { Navigate } from "react-router";
import { AccessLimitedBanner } from "./AccessLimitedBanner";
import { AskAnywhere } from "./AskAnywhere";
import { CatalogAsk } from "./CatalogAsk";
import { type GateReady, ProtectedGate } from "./ProtectedGate";
import { StockAsk } from "./StockAsk";
import { useAskAreas } from "./askAreas";
import { Briefing } from "./briefing/Briefing";
import { NEXT_DENIED_STATE, nextPreviewEnabled, vnextAdmits } from "./landing";
import { lazyPage } from "./lazyPage";
import { navigatorNav } from "./nav-model";
import { scopeMenuStores } from "./scope-stores";
import { useScopeChange } from "./useScopeChange";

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

// The VNext module loads on demand (only for an admitted role), so the legacy bundle path is untouched.
const VNextShell = lazyPage(() => import("@/next"), "VNextShell");

/**
 * The scope the shell shows (RT-1726 C5). A store-limited member with no active store is not looking
 * at "All stores": every read is narrowed to their grant, so the scope is "My stores", with the
 * server's grant length as its count (Backend-Core lists only live stores in the grant, so the
 * count never includes a deleted store). Computed here so `src/next` holds no access logic.
 */
export function scopeOf(
  activeStore: { id?: string; name?: string } | null | undefined,
  access: "all" | "specific" | undefined,
  grant: readonly string[] | undefined,
): VNextAdapter["scope"] {
  const limited = access === "specific";
  const storeId = activeStore?.id ?? null;
  return {
    storeId,
    storeName: activeStore?.name ?? null,
    kind: storeId ? "store" : limited ? "mine" : "tenant",
    limited,
    accessCount: limited && grant ? grant.length : null,
  };
}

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
  const membership = context.memberships?.find((m) => m.tenant_id === context.active_tenant?.id);
  const storeAccess = storeAccessOf(context, membership);
  const trackedOn = trackedSellingOn(trackedSelling.data);
  const roleLabel = isPlatformAdminRole(context)
    ? t(roleKey("platform_admin"))
    : roleCode
      ? t(roleKey(roleCode))
      : "";

  const groups = useMemo(
    () =>
      navigatorNav(roleCode, {
        platformAdmin,
        hasTrackedProducts,
        trackedSellingOn: trackedOn,
        storeAccess,
      }),
    [roleCode, platformAdmin, hasTrackedProducts, trackedOn, storeAccess],
  );
  const destinations = useMemo(
    () => groups.flatMap((g) => g.entries.map((e) => ({ label: t(e.label), to: e.to }))),
    [groups, t],
  );
  const allowedPaths = useMemo(() => new Set(destinations.map((d) => d.to)), [destinations]);
  const name = user?.display_name ?? user?.email ?? "";

  const askAreas = useAskAreas();
  const adapter: VNextAdapter = {
    userId: user?.id,
    userName: name,
    userInitial: Array.from(name.trim())[0]?.toUpperCase() ?? "",
    roleLabel,
    tenantName: context.active_tenant?.name ?? "",
    scope: scopeOf(context.active_store, storeAccess, membership?.accessible_store_ids),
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
    salesAsk: <ManagerSalesMount />,
    shiftAsk: <ShiftAskMount />,
    catalogAsk: <CatalogAsk page={{ kind: "products" }} collapsed />,
    stockAsk: (page) => <StockAsk page={page} />,
    briefing: <Briefing />,
    askAnywhere:
      askAreas.length > 0
        ? (workspace) => <AskAnywhere areas={askAreas} workspace={workspace} />
        : undefined,
    booksAsk: (filter) => <OpsAskMount page={{ kind: "sync", ...filter }} />,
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
  if (!nextPreviewEnabled()) return <Navigate to="/" replace state={NEXT_DENIED_STATE} />;
  return (
    <ProtectedGate>
      {(ready) =>
        vnextAdmits(ready.context) ? (
          <NextFrame ready={ready} />
        ) : (
          // Not admitted: /next does not exist for this person, as for any unknown address. The
          // state marks the hop so "/" never sends them straight back (RT-1726 I2).
          <Navigate to="/" replace state={NEXT_DENIED_STATE} />
        )
      }
    </ProtectedGate>
  );
}
