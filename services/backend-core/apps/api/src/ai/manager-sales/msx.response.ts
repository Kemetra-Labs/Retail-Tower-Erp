/**
 * RT-1539 — maps a Gateway result to the contract's 200 body (`answer | refusal | unavailable`), or to
 * the 404 / 500 it must be instead. Pure.
 *
 *   ok                                   -> the validated `answer`
 *   declined (a preflight refusal)       -> `refusal`, family `answer`
 *   fallback not_authorized / store_out_of_scope -> the non-disclosing 404 (never a 200 body)
 *   fallback in the contract's eleven    -> `unavailable`, family `gateway`, the reason used verbatim
 *   any other fallback                   -> a server fault (500): nothing in a tier-0 run can produce
 *                                           it but a defect, and the reservation is already released
 *
 * RT-1819: a lexicon miss that C4 rule 1 keeps from the model declines with the internal code
 * `MSX_UNSUPPORTED_NOT_RESCUED` (nothing reserved); it is the same `unsupported_question` refusal as
 * before. A model-assisted result is never a 200 (`mapTier0Result`, `model_assisted_not_exposed`).
 */
import type { AiGatewayResult } from "../gateway/ai-gateway.types";
import { MSX_UNSUPPORTED_NOT_RESCUED } from "../language/understand";
import { mapTier0Result, withFollowUp, type Tier0Body, type Tier0Mapped } from "../tier0/answer";
import { MSX_REFUSAL_CODES, MSX_UNAVAILABLE_CODES, type MsxRefusalCode, type MsxUnavailableCode } from "./msx.constants";
import type { ManagerSalesAnswer } from "./msx.output";

export type ExplainBody = Tier0Body<ManagerSalesAnswer, MsxRefusalCode, MsxUnavailableCode>;

const CODES = { refusals: MSX_REFUSAL_CODES, unavailable: MSX_UNAVAILABLE_CODES };

/** The unreserved internal C4 rule 1 decline is the unchanged `unsupported_question` refusal. */
function publicOf(result: AiGatewayResult<ManagerSalesAnswer>): AiGatewayResult<ManagerSalesAnswer> {
  if (result.kind !== "declined" || result.reserved === true || result.decline.code !== MSX_UNSUPPORTED_NOT_RESCUED) return result;
  return { kind: "declined", decline: { code: "unsupported_question" } };
}

/** `question` is the typed one, if any: a refused bare follow-up names its period (RTV-114). */
export function mapResult(result: AiGatewayResult<ManagerSalesAnswer>, question?: string): Tier0Mapped<ManagerSalesAnswer, MsxRefusalCode, MsxUnavailableCode> {
  return withFollowUp(mapTier0Result(publicOf(result), CODES), question);
}
