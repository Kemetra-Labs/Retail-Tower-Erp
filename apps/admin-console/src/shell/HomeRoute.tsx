/**
 * RT-1726 (RT-1725 C3/C4): the landing gate of `/` and `/alerts`. It asks the one resolver
 * (`landingFor`) and either sends the person to `/next` or renders the legacy page it wraps.
 * Since the RT-1750 cutover `LANDING_ROLES` holds every console role, so they land on `/next`; a
 * role VNext does not admit gets the legacy page.
 *
 * I2: a redirect away from `/next` carries `NEXT_DENIED_STATE`; seeing it here, the gate renders the
 * legacy page and never redirects again, so a path is at most two hops whatever the configuration.
 */
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { Navigate, useLocation } from "react-router";
import { isNextDenied, landingFor } from "./landing";

export function LandingGate({
  children,
  landingRoles,
}: Readonly<{
  children: React.ReactNode;
  /** The owner-controlled list lives in `landing.ts`; a test may inject another. */
  landingRoles?: ReadonlySet<string>;
}>): React.JSX.Element {
  const { context } = useActiveContextValue();
  const location = useLocation();
  if (!isNextDenied(location.state) && landingFor(context, { landingRoles }) === "/next") {
    return <Navigate to="/next" replace />;
  }
  return <>{children}</>;
}
