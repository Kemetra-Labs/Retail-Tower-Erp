/**
 * RT-665, shared since RTV-69: the catalog words for a plan's state, a feature's status and a
 * meter's figures, used by the classic panel and by Organization > Features.
 */
import { type MessageKey, formatNumber, type useT } from "@/i18n";
import type { FeatureStatus, MeterModel, PlanStateKey } from "./aiLogic";

export const STATE_KEY: Record<PlanStateKey, MessageKey> = {
  none: "aiPlan.state.none",
  trial: "aiPlan.state.trial",
  active: "aiPlan.state.active",
  grace: "aiPlan.state.grace",
  expired: "aiPlan.state.expired",
  cancelled: "aiPlan.state.cancelled",
  unknown: "aiPlan.state.unknown",
};

export const STATUS_KEY: Record<FeatureStatus, MessageKey> = {
  available: "aiPlan.status.available",
  notInPlan: "aiPlan.status.notInPlan",
  trialEnded: "aiPlan.status.trialEnded",
  readOnly: "aiPlan.status.readOnly",
  switchedOff: "aiPlan.status.switchedOff",
  temporarilyUnavailable: "aiPlan.status.temporarilyUnavailable",
};

export function meterState(
  meter: MeterModel,
  { t, time }: Readonly<{ t: ReturnType<typeof useT>; time: React.ReactNode }>,
): React.ReactNode {
  if (meter.noAllowance) return t.rich("aiPlan.meter.none", { time });
  if (meter.allowanceUsed) return t.rich("aiPlan.meter.used", { time });
  return t.rich("aiPlan.meter.left", {
    remaining: formatNumber(meter.remaining, t.locale),
    limit: formatNumber(meter.limit, t.locale),
    time,
  });
}
