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
 */
import type { AiGatewayResult } from "../gateway/ai-gateway.types";
import { mapTier0Result, type Tier0Body, type Tier0Mapped } from "../tier0/answer";
import { MSX_REFUSAL_CODES, MSX_UNAVAILABLE_CODES, type MsxRefusalCode, type MsxUnavailableCode } from "./msx.constants";
import type { ManagerSalesAnswer } from "./msx.output";

export type ExplainBody = Tier0Body<ManagerSalesAnswer, MsxRefusalCode, MsxUnavailableCode>;

const CODES = { refusals: MSX_REFUSAL_CODES, unavailable: MSX_UNAVAILABLE_CODES };

export function mapResult(result: AiGatewayResult<ManagerSalesAnswer>): Tier0Mapped<ManagerSalesAnswer, MsxRefusalCode, MsxUnavailableCode> {
  return mapTier0Result(result, CODES);
}
