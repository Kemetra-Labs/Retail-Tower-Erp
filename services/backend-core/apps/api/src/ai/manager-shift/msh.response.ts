/**
 * RT-1696 — maps a Gateway result to the contract's 200 body (`answer | refusal | unavailable`), or to
 * the 404 / 500 it must be instead. Pure.
 *
 *   ok                                          -> the validated `answer`
 *   declined (a preflight refusal)              -> `refusal`, family `answer`
 *   evidence_unavailable + not_found            -> the non-disclosing 404 (a shift or store out of scope)
 *   fallback not_authorized / store_out_of_scope -> the non-disclosing 404 (never a 200 body)
 *   fallback in the contract's eleven           -> `unavailable`, family `gateway`
 *   any other fallback                          -> a server fault (500)
 */
import type { AiGatewayResult } from "../gateway/ai-gateway.types";
import { mapTier0Result, type Tier0Body, type Tier0Mapped } from "../tier0/answer";
import { MSH_REFUSAL_CODES, MSH_UNAVAILABLE_CODES, type MshRefusalCode, type MshUnavailableCode } from "./msh.constants";
import type { MshRecordedOutcome } from "./msh.outcomes";
import type { ManagerShiftAnswer } from "./msh.output";

export type ShiftExplainBody = Tier0Body<ManagerShiftAnswer, MshRefusalCode, MshUnavailableCode>;
export type ShiftMapped = Tier0Mapped<ManagerShiftAnswer, MshRefusalCode, MshUnavailableCode>;

const CODES = { refusals: MSH_REFUSAL_CODES, unavailable: MSH_UNAVAILABLE_CODES };

export function mapShiftResult(result: AiGatewayResult<ManagerShiftAnswer>, recorded: MshRecordedOutcome | null): ShiftMapped {
  if (recorded === "not_found" && result.kind === "fallback" && result.reason === "evidence_unavailable") return { kind: "not_found" };
  return mapTier0Result(result, CODES);
}
