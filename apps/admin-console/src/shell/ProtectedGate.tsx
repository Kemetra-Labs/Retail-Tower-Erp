import { NoAccess } from "@/auth/NoAccess";
/**
 * Protected gate (SF-2/SF-3, T031), extracted from ProtectedArea by RT-1717 so the legacy shell and
 * the VNext shell (/next) share ONE gate. Behavior is unchanged: `ProtectedArea` still renders the
 * AppShell through it. The gate renders the surface chosen by the server-resolved context.
 *
 * Protected area (SF-2/SF-3, T031). Renders the right surface based on the
 * server-resolved context — never a frontend authorization decision
 * (FR-003-004), only rendering of backend truth:
 *
 *  - loading                  → nothing yet (context resolving)
 *  - session lost (401, S5)   → redirect to SF-1 /signin
 *  - no memberships (S7)      → NoAccess; a platform admin goes to /platform, or
 *                               works in the organization they opened, with or
 *                               without a support session (RT-844, RT-1468)
 *  - no active tenant (multi) → ScopeGate (S2)
 *  - active tenant resolved   → AppShell
 *
 * The 401 path runs through the auth interceptor (refresh-once + retry); if the
 * refresh also fails the session is lost and we route to SF-1. This is why a
 * 401 (not signed in / expired) is distinct from a 200 with zero memberships
 * (signed in, no access).
 *
 * RT-621: a 429 on the context read is not "signed out". With no context yet,
 * the area shows the rate-limit banner (countdown + retry), never /signin.
 */
import { RateLimitBanner } from "@/components/RateLimitBanner";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { useProviderBehindCache } from "@/context/useActiveContext";
import { Navigate, useLocation } from "react-router";
import { ScopeGate } from "./ScopeGate";
import { type SignInRedirectState, returnPathOf } from "./return-path";
import { useSignOut } from "./useSignOut";

type Context = NonNullable<ReturnType<typeof useActiveContextValue>["context"]>;

/**
 * RT-844: a platform admin inside a support session has no membership of their
 * own, so the session stands in for one. Only the session's own tenant counts,
 * and only for a platform admin; every read stays authorized server-side.
 */
function inSupportSession(context: Context): boolean {
  const session = context.support_session;
  return (
    context.user?.is_platform_admin === true &&
    session != null &&
    context.active_tenant?.id === session.tenant_id
  );
}

/** What a shell receives once the gate has let the user in. */
export interface GateReady {
  /** The resolved context: an authenticated user with an active tenant. */
  readonly context: Context;
  readonly signOut: () => Promise<void>;
}

export function ProtectedGate({
  children,
}: Readonly<{ children: (ready: GateReady) => React.ReactNode }>): React.JSX.Element | null {
  const value = useActiveContextValue();
  const { context, isLoading, sessionLost, rateLimited, membershipCount } = value;
  const behindCache = useProviderBehindCache(value);
  const signOut = useSignOut();
  const location = useLocation();

  if (!context && !sessionLost && rateLimited) {
    return (
      <main className="rate-limited-area">
        <RateLimitBanner dismissible={false} />
      </main>
    );
  }
  if (isLoading) {
    return null;
  }
  if (behindCache) {
    // RT-980: sign-in has already replaced the signed-out entry in the cache; the
    // provider's notification is on its way. Do not bounce back to /signin on the
    // stale value (nothing there sends an authenticated user on).
    return null;
  }
  if (sessionLost || !context) {
    // Not authenticated (no cookie) or session expired and refresh failed (S5).
    // RT-355: keep the requested URL so sign-in can return to it.
    const state: SignInRedirectState = { from: returnPathOf(location) };
    return <Navigate to="/signin" replace state={state} />;
  }
  if (membershipCount === 0 && !inSupportSession(context)) {
    // RT-844: zero memberships is NoAccess only for a user with no other way in.
    // A platform admin has the console, so the screen never claims "no access".
    if (context.user?.is_platform_admin !== true) return <NoAccess onSignOut={signOut} />;
    // RT-1468 (owner decision 2026-11-18): a platform admin who opened an organization
    // directly (no membership, no support session) works in it; the server admits and
    // records every request. With no organization open, the platform console is home.
    if (!context.active_tenant) return <Navigate to="/platform" replace />;
  }
  if (!context.active_tenant) {
    return <ScopeGate />;
  }
  // Authenticated + scope resolved: the caller's shell wraps the routed surface (T009).
  // RT-268: the caller keys the surface by scope, so a scope change remounts it and every
  // filter, selection and draft that belonged to the old scope is dropped.
  return <>{children({ context, signOut })}</>;
}
