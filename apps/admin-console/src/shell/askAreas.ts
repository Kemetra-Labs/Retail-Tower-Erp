/**
 * RTV-78: the Ask areas this member has: the role allows them and the server's entitlement read says
 * they are available. One read shared by the morning summary and the Ask sheet; a role without any
 * Ask sends nothing, and any refusal or failure is "none" (OPTIONAL_DEGRADE).
 */
import { useAiFeaturesAvailable } from "@/components/ai-answer/useAiFeatureAvailable";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { LINES, type LineId } from "./briefing/briefingLines";

const NONE: readonly LineId[] = [];

export function useAskAreas(): readonly LineId[] {
  const { context } = useActiveContextValue();
  const tenantId = context?.active_tenant?.id ?? null;
  const forRole = LINES.filter((line) => line.roleOf(context) !== null);
  const features = useAiFeaturesAvailable(tenantId, forRole.length > 0, "ask-areas");
  if (tenantId === null) return NONE;
  return forRole.filter((line) => features.includes(line.featureId)).map((line) => line.id);
}
