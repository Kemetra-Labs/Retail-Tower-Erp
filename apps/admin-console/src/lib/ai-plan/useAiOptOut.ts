/**
 * RTV-69: the owner's opt-out of one AI feature, off or on again.
 *
 * The body names the opt-out version last read (`expectedOptOutVersion`), so a change someone else
 * made meanwhile is a 409 and never overwritten. The `Idempotency-Key` is tied to the body: a repeat
 * after no answer, a 5xx, a 425 or a 429 reuses it and the server replays instead of writing twice.
 * A saved answer is the whole updated plan and replaces the cached read; every other read under the
 * tenant's `ai-entitlements` prefix (the Ask panels' availability) is fetched again.
 */
import { consolePutTenantAiFeatureOptOut } from "@/lib/ai-entitlements-queries";
import { KeyedAttempt, errorCodeOf, errorRequestIdOf } from "@/lib/write-outcome";
import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { toPanelModel } from "./aiLogic";
import { type AiPlanResult, aiPlanKeys } from "./useAiPlan";

export type OptOutRefusal =
  | "changed"
  | "notInPlan"
  | "forbidden"
  | "unavailable"
  | "sessionExpired"
  | "inProgress"
  | "rateLimited"
  | "rejected";

export type OptOutOutcome =
  | { kind: "saved" }
  /** No version to name: the plan has to be read again first. Nothing was sent. */
  | { kind: "unread" }
  /** No answer, or a 5xx: whether it changed is unknown. */
  | { kind: "unknown"; requestId?: string }
  | { kind: "refused"; why: OptOutRefusal; status: number; code?: string; requestId?: string };

export const AI_OPT_OUT_REASON_MAX = 500;

const BY_STATUS: Readonly<Record<number, OptOutRefusal>> = {
  401: "sessionExpired",
  403: "forbidden",
  404: "unavailable",
  425: "inProgress",
  429: "rateLimited",
};

function refusalOf(status: number, code: string | undefined): OptOutRefusal {
  if (code === "ai_opt_out_changed_concurrently") return "changed";
  if (code === "not_entitled") return "notInPlan";
  return BY_STATUS[status] ?? "rejected";
}

/** The answers after which the same change is sent again with the same key. */
function keepsKey(outcome: OptOutOutcome): boolean {
  if (outcome.kind === "unknown") return true;
  return (
    outcome.kind === "refused" && (outcome.why === "inProgress" || outcome.why === "rateLimited")
  );
}

export function useAiOptOut(tenantId: string, featureId: string) {
  const qc = useQueryClient();
  const attempt = useRef(new KeyedAttempt());
  const queryKey = aiPlanKeys.tenant(tenantId, "full");

  async function put(optedOut: boolean, reason: string): Promise<OptOutOutcome> {
    const read = qc.getQueryData<AiPlanResult>(queryKey);
    const model = read?.kind === "ok" && read.model.kind === "full" ? read.model : undefined;
    if (model === undefined || model.optOutVersion === null) return { kind: "unread" };
    const body = { expectedOptOutVersion: model.optOutVersion, optedOut, reason };
    const key = attempt.current.keyFor(JSON.stringify(body));
    try {
      const res = await consolePutTenantAiFeatureOptOut(tenantId, featureId, body, key);
      const requestId = errorRequestIdOf(res.error);
      if (res.status >= 500) return { kind: "unknown", requestId };
      if (res.status >= 400) {
        const code = errorCodeOf(res.error);
        const why = refusalOf(res.status, code);
        return { kind: "refused", why, status: res.status, code, requestId };
      }
      const saved = toPanelModel(res.data, "full");
      if (saved) {
        const next: AiPlanResult = { kind: "ok", model: saved };
        qc.setQueryData(queryKey, next);
      }
      return { kind: "saved" };
    } catch {
      return { kind: "unknown" };
    }
  }

  return {
    queryKey,
    submit: async (optedOut: boolean, reason: string): Promise<OptOutOutcome> => {
      const outcome = await put(optedOut, reason);
      if (!keepsKey(outcome)) attempt.current.settle();
      void qc.invalidateQueries({ queryKey: ["ai-entitlements", tenantId] });
      return outcome;
    },
  };
}
