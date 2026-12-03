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
import { mapTier0Result, type Tier0Body, type Tier0Mapped } from "../tier0/answer";
import { MOX_REFUSAL_CODES, MOX_UNAVAILABLE_CODES, type MoxRefusalCode, type MoxUnavailableCode } from "./mox.constants";
import type { ManagerOpsAnswer } from "./mox.output";

export type OpsExplainBody = Tier0Body<ManagerOpsAnswer, MoxRefusalCode, MoxUnavailableCode>;

const CODES = { refusals: MOX_REFUSAL_CODES, unavailable: MOX_UNAVAILABLE_CODES };

export function mapOpsResult(
  result: AiGatewayResult<ManagerOpsAnswer>,
  recordedRefusal: MoxRefusalCode | null,
): Tier0Mapped<ManagerOpsAnswer, MoxRefusalCode, MoxUnavailableCode> {
  return mapTier0Result(result, CODES, recordedRefusal);
}
