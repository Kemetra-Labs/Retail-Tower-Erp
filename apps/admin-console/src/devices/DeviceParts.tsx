/**
 * RT-371 shared presenters for the fleet table and the device detail. Each
 * state renders as text first (UX-02); colour only reinforces it. Nothing here
 * renders "healthy": trust state is the credential's state, last seen is
 * activity with its source, and unknown stays unknown (RT-287 D-Q6).
 */
import { useT } from "@/i18n";
import { trustBadgeClass, trustStateView } from "./deviceLogic";
import "./devices.css";

export function TrustBadge({ trustState }: Readonly<{ trustState: string }>): React.JSX.Element {
  const t = useT();
  const view = trustStateView({ trustState });
  // An unrecognised state is unknown, not a failure (DESIGN.md 13.7 rule 4): the extra hook lets
  // the Premium Living layer draw it with the UX-02 dashed style; the legacy look is unchanged.
  const unknown = view.key === "devices.trust.unknown" ? " device-trust--unknown" : "";
  return <span className={`${trustBadgeClass({ trustState })}${unknown}`}>{t(view.key)}</span>;
}
