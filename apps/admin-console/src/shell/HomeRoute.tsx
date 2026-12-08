/**
 * RT-1726 (RT-1725 C3/C4): the landing gate of `/` and `/alerts`. It asks the one resolver
 * (`landingFor`) and either sends the person to `/next` or renders the legacy page it wraps.
 * While `LANDING_ROLES` is empty (the owner has not approved any cutover) it always renders the
 * legacy page, so this component changes nothing a person sees today.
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
