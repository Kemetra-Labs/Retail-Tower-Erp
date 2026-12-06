import { RateLimitBanner } from "@/components/RateLimitBanner";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
/**
 * SF-2 authenticated app shell (T027; RF-2 T009/T010), on the Shell v3 frame
 * (RT-969, owner-approved canvas 2026-10-30): the sidebar at the inline start
 * holds the brand, the scope switcher and the grouped navigation; the 64px top
 * bar holds the Ctrl K navigator and the user menu (language and theme); the
 * routed surface renders in the content container. The frame every RF-2..RF-7
 * family attaches to. RT-270 (UX-09: no dead destinations): a destination is
 * listed only once it is built (`nav-model.ts`).
 */
import { isPlatformAdminRole, roleCodeOf, storeAccessOf } from "@/context/effectiveRole";
import { canReadErpStatus } from "@/erp-status/erpStatusLogic";
import { roleKey, useT } from "@/i18n";
import {
  SupportSessionBarSlot,
  SupportSessionBoundary,
} from "@/platform/session/SupportSessionBoundary";
import { useSupportSession } from "@/platform/session/useSupportSession";
import { trackedSellingOn } from "@/tracked-selling/trackedSellingLogic";
import { useTrackedSellingQuery } from "@/tracked-selling/useTrackedSelling";
import { useTrackingSummary } from "@/tracking/useTracking";
import { AccessLimitedBanner } from "./AccessLimitedBanner";
import { useShellNavigator } from "./Navigator";
import { ScopeHeader } from "./ScopeHeader";
import { NavEntries, ShellContent, ShellSidebar, ShellTopBar, SkipLink } from "./ShellFrame";
import { ShellMenuDrawer, useShellMenu, useShellMenuId } from "./ShellMenu";
import { navigatorNav, tenantNav } from "./nav-model";

export interface AppShellProps {
  onSignOut: () => void | Promise<void>;
  children?: React.ReactNode;
}

export function AppShell({ onSignOut, children }: Readonly<AppShellProps>): React.JSX.Element {
  const t = useT();
  const { context } = useActiveContextValue();
  const supportSession = useSupportSession();
  // RT-1468 (owner decision 2026-11-18): a support session no longer limits the shell. The
  // tenant surface, scope switcher and navigation render as usual; the session only adds its
  // bar. RT-781's read-only shell is gone.
  const inSession = supportSession !== null;
  const user = context?.user;
  // A platform admin without a membership is gated as an owner (effectiveRole.ts) but
  // labelled as what they are.
  const roleCode = roleCodeOf(context);
  const roleLabel = isPlatformAdminRole(context)
    ? t(roleKey("platform_admin"))
    : roleCode
      ? t(roleKey(roleCode))
      : undefined;
  // RT-455 (TR-6): the tracking entry waits for the server's summary.
  const hasTrackedProducts = useTrackingSummary(context?.active_tenant?.id ?? null, roleCode, true);
  // RT-455 part 1 (OD-T4): and only while the tenant's tracked-selling switch is
  // on. Asked only once the summary has tracked products, as the entry needs both.
  const trackedSelling = useTrackedSellingQuery(
    context?.active_tenant?.id ?? null,
    roleCode,
    hasTrackedProducts === true,
  );
  const signals = {
    platformAdmin: user?.is_platform_admin === true,
    hasTrackedProducts,
    trackedSellingOn: trackedSellingOn(trackedSelling.data),
    // RT-1726: Audit is not offered to a store-limited tenant admin (RT-1720 answers it 403).
    storeAccess: storeAccessOf(
      context,
      context?.memberships?.find((m) => m.tenant_id === context.active_tenant?.id),
    ),
  };
  const groups = tenantNav(roleCode, signals);
  // The Ctrl K navigator lists the same groups plus the navigator-only
  // destinations the sidebar deliberately omits (nav-model.ts).
  const navigatorGroups = navigatorNav(roleCode, signals);
  const menu = useShellMenu();
  const menuId = useShellMenuId();
  const navigator = useShellNavigator();

  return (
    // RT-1708 phase 1: `pl-shell` opts the tenant shell (not the platform shell) into the scoped
    // Premium Living chrome (src/styles/premium-living-shell.css).
    <div className={inSession ? "shell shell--session pl-shell" : "shell pl-shell"}>
      <SkipLink />
      <ShellTopBar
        menu={menu}
        menuId={menuId}
        navigator={navigator}
        groups={groups}
        navigatorGroups={navigatorGroups}
        withStores
        user={user}
        roleLabel={roleLabel}
        accountLink
      />

      {/* RT-781: the support-session bar, only while a support session is open. */}
      <div className="shell-session-slot">
        <SupportSessionBarSlot controller={supportSession} />
      </div>
      <ShellSidebar
        navLabel={t("shell.nav.label")}
        tag={t("app.productTag")}
        groups={groups}
        scope={<ScopeHeader />}
        systemStatus={canReadErpStatus(roleCode)}
        onSignOut={onSignOut}
      />

      <ShellMenuDrawer
        menu={menu}
        drawerId={menuId}
        user={user}
        roleLabel={roleLabel}
        navLabel={t("shell.nav.label")}
        onSignOut={onSignOut}
        renderNav={(onNavigate) => <NavEntries groups={groups} onNavigate={onNavigate} />}
      />

      <ShellContent dirtyScope>
        {/* RT-621: any 429 shows here, above the surface, without blocking it. */}
        <RateLimitBanner />
        {/* RT-1350 5a: a self-signup tenant is limited until a platform admin unlocks it. */}
        <AccessLimitedBanner />
        <SupportSessionBoundary controller={supportSession}>{children}</SupportSessionBoundary>
      </ShellContent>
    </div>
  );
}
