/**
 * RT-1667 — maps a Gateway result to the contract's 200 body (`answer | refusal | unavailable`), or to
 * the 404 / 500 it must be instead. Pure.
 *
 *   ok                                            -> the validated `answer`
 *   declined (a preflight refusal)                -> `refusal`, family `answer`
 *   evidence_unavailable with a recorded refusal  -> `refusal` `sale_not_found` (decided by the first
 *                                                    read; the reservation was released)
 *   fallback not_authorized / store_out_of_scope  -> the non-disclosing 404 (never a 200 body)
 *   fallback in the contract's eleven             -> `unavailable`, family `gateway`
 *   any other fallback                            -> a server fault (500)
 */
import type { AiGatewayResult } from "../gateway/ai-gateway.types";
import { MOX_REFUSAL_CODES, MOX_UNAVAILABLE_CODES, type MoxRefusalCode, type MoxUnavailableCode } from "./mox.constants";
import type { ManagerOpsAnswer } from "./mox.output";

export type OpsExplainBody =
  | ManagerOpsAnswer
  | { readonly kind: "refusal"; readonly family: "answer"; readonly code: MoxRefusalCode }
  | { readonly kind: "unavailable"; readonly family: "gateway"; readonly code: MoxUnavailableCode };

export type OpsMapped =
  | { readonly kind: "body"; readonly body: OpsExplainBody }
  | { readonly kind: "not_found" }
  | { readonly kind: "fault"; readonly reason: string };

const REFUSALS: ReadonlySet<string> = new Set(MOX_REFUSAL_CODES);
const UNAVAILABLE: ReadonlySet<string> = new Set(MOX_UNAVAILABLE_CODES);

export function mapOpsResult(result: AiGatewayResult<ManagerOpsAnswer>, recordedRefusal: MoxRefusalCode | null): OpsMapped {
  switch (result.kind) {
    case "ok":
      return { kind: "body", body: result.output };
    case "declined":
      return REFUSALS.has(result.decline.code)
        ? { kind: "body", body: { kind: "refusal", family: "answer", code: result.decline.code as MoxRefusalCode } }
        : { kind: "fault", reason: "unknown_decline" };
    case "fallback":
      if (result.reason === "not_authorized" || result.reason === "store_out_of_scope") return { kind: "not_found" };
      if (result.reason === "evidence_unavailable" && recordedRefusal !== null) {
        return { kind: "body", body: { kind: "refusal", family: "answer", code: recordedRefusal } };
      }
      return UNAVAILABLE.has(result.reason)
        ? { kind: "body", body: { kind: "unavailable", family: "gateway", code: result.reason as MoxUnavailableCode } }
        : { kind: "fault", reason: result.reason };
  }
}
