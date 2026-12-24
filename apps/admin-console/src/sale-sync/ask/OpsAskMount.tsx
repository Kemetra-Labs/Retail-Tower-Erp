/**
 * RT-1850: where the sync-doctor Ask panel is mounted (a sale's detail page with that sale, and the
 * VNext Books sync page with its store filter, through the `booksAsk` adapter slot).
 *
 * OPTIONAL_DEGRADE, like the Manager Sales and Shift & Cash panels: when it is off, unavailable or
 * crashing, the page must be unaffected. So:
 *  - the role gate decides first: a role without the panel renders nothing and sends nothing;
 *  - then the server's AI entitlements read must say `ai.manager_ops.ask_explain` is available
 *    (production grants no AI feature today, so the panel stays hidden there until a gated grant);
 *  - everything the panel does sits inside an error boundary that shows one quiet line and never
 *    reaches the page around it. The original error is not forwarded anywhere.
 */
import "@/components/ai-answer/ai-answer.css";
import { AskBoundary } from "@/components/ai-answer/AnswerLists";
import { askAccessOf } from "@/components/ai-answer/askAccess";
import { useAiFeatureAvailable } from "@/components/ai-answer/useAiFeatureAvailable";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { OpsAskPanel } from "./OpsAskPanel";
import { MANAGER_OPS_FEATURE_ID, type OpsPage, opsAskRoleOf, opsScopeKey } from "./opsAskLogic";

/** `enabled`: the server's availability answer, from a caller that has read it; then nothing is read. */
export function OpsAskMount({
  page,
  enabled,
}: Readonly<{ page: OpsPage; enabled?: boolean }>): React.JSX.Element | null {
  const { context } = useActiveContextValue();
  const role = opsAskRoleOf(context);
  const tenantId = context?.active_tenant?.id ?? null;
  const available = useAiFeatureAvailable(
    tenantId,
    enabled === undefined && role !== null,
    MANAGER_OPS_FEATURE_ID,
    "manager-ops-availability",
  );
  if (!(enabled ?? available) || role === null || tenantId === null) return null;
  // RT-1852: the same scope rules as the Shift & Cash and Sales panels.
  const { tenantWide } = askAccessOf(context, tenantId);
  return (
    <AskBoundary crashedKey="aiManagerOps.crashed">
      <OpsAskPanel key={opsScopeKey(page)} page={page} tenantWide={tenantWide} role={role} />
    </AskBoundary>
  );
}
