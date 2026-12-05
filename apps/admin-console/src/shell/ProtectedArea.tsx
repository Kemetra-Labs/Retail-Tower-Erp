// Module order is stylesheet order (one global sheet). Before RT-1717 this file imported NoAccess,
// the banners and the context provider, then AppShell, then ScopeGate. The side-effect imports below
// keep that order, so the legacy cascade stays rule-for-rule what it was (checked against the
// baseline build by comparing the two stylesheets' rule order).
import "@/auth/NoAccess";
import "@/components/RateLimitBanner";
import "@/context/ActiveContextProvider";
import { Outlet } from "react-router";
import { AppShell } from "./AppShell";
import { ProtectedGate } from "./ProtectedGate";

/**
 * Protected area (SF-2/SF-3, T031): the legacy tenant shell behind the shared gate. The gate
 * (loading, session lost, rate limit, no access, scope chooser) lives in ProtectedGate since
 * RT-1717 and is unchanged; this component only chooses the AppShell for a resolved scope.
 *
 * RT-268: keyed by scope, so a scope change remounts the surface and every filter, selection and
 * draft that belonged to the old scope is dropped.
 */
export function ProtectedArea(): React.JSX.Element | null {
  return (
    <ProtectedGate>
      {({ context, signOut }) => {
        const scopeKey = `${context.active_tenant?.id}/${context.active_store?.id ?? "all"}`;
        return (
          <AppShell onSignOut={signOut}>
            <Outlet key={scopeKey} />
          </AppShell>
        );
      }}
    </ProtectedGate>
  );
}
