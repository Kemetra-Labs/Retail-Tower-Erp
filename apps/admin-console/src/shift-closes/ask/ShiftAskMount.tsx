/**
 * RT-1849: where the Manager Shift & Cash Ask panel is mounted (the Shift closes list, and a close
 * detail page with that close).
 *
 * OPTIONAL_DEGRADE, like the Manager Sales panel: when it is off, unavailable or crashing, the shift
 * pages must be unaffected. So:
 *  - the role gate decides first: a role without the panel renders nothing and sends nothing;
 *  - then the server's AI entitlements read must say `ai.manager_shift.ask_explain` is available
 *    (production grants no AI feature today, so the panel stays hidden there until a gated grant);
 *  - everything the panel does sits inside an error boundary that shows one quiet line and never
 *    reaches the page around it. The original error is not forwarded anywhere, so no question or
 *    figure can leave with it.
 */
import "@/components/ai-answer/ai-answer.css";
import { useAiFeatureAvailable } from "@/components/ai-answer/useAiFeatureAvailable";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { useT } from "@/i18n";
import { Component, type ReactNode } from "react";
import { ShiftAskPanel } from "./ShiftAskPanel";
import { MANAGER_SHIFT_FEATURE_ID, type ShiftOnPage, shiftAskRoleOf } from "./shiftAskLogic";
import { useAskScope } from "./useAskScope";

function Crashed(): React.JSX.Element {
  const t = useT();
  return <output className="ams-crashed">{t("aiManagerShift.crashed")}</output>;
}

class PanelBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    return this.state.failed ? <Crashed /> : this.props.children;
  }
}

function PanelBody({
  tenantId,
  role,
  shift,
}: Readonly<{
  tenantId: string;
  role: string;
  shift: ShiftOnPage | null;
}>): React.JSX.Element | null {
  const scope = useAskScope(tenantId);
  if (!scope) return null;
  const stores = scope.stores.map((s) => ({
    id: s.id,
    name: s.name,
    timezone: "timezone" in s ? s.timezone : undefined,
  }));
  return <ShiftAskPanel stores={stores} tenantWide={scope.tenantWide} role={role} shift={shift} />;
}

/**
 * `shift`: the close of a detail page (its id and store), or omitted on the list. `enabled`
 * overrides the server's availability answer (tests only); when it is given, nothing is read.
 */
export function ShiftAskMount({
  shift = null,
  enabled,
}: Readonly<{ shift?: ShiftOnPage | null; enabled?: boolean }>): React.JSX.Element | null {
  const { context } = useActiveContextValue();
  const role = shiftAskRoleOf(context);
  const tenantId = context?.active_tenant?.id ?? null;
  const available = useAiFeatureAvailable(
    tenantId,
    enabled === undefined && role !== null,
    MANAGER_SHIFT_FEATURE_ID,
    "manager-shift-availability",
  );
  if (!(enabled ?? available) || role === null || tenantId === null) return null;
  return (
    <PanelBoundary>
      <PanelBody tenantId={tenantId} role={role} shift={shift} />
    </PanelBoundary>
  );
}
