/**
 * RTV-64 — maps a Gateway result to the contract's 200 body (`answer | refusal | unavailable`), or to the
 * 404 / 500 it must be instead. Pure. The rules are `mapTier0Result`'s, plus: `evidence_unavailable` with a
 * recorded `not_found` is the non-disclosing 404 (a store or product that is not the caller's to read).
 */
import type { AiGatewayResult } from "../gateway/ai-gateway.types";
import { mapTier0Result, type Tier0Body, type Tier0Mapped } from "../tier0/answer";
import { ALL_IN_SCOPE } from "../tier0/pack";
import { MST_REFUSAL_CODES, MST_UNAVAILABLE_CODES, type MstRefusalCode, type MstUnavailableCode } from "./mst.constants";
import type { MstRecordedOutcome } from "./mst.outcomes";
import type { ManagerStockAnswer } from "./mst.output";
import type { ManagerStockExplainRequest } from "./mst.request";

export type StockExplainBody = Tier0Body<ManagerStockAnswer, MstRefusalCode, MstUnavailableCode>;

const CODES = { refusals: MST_REFUSAL_CODES, unavailable: MST_UNAVAILABLE_CODES };

export function mapStockResult(
  result: AiGatewayResult<ManagerStockAnswer>,
  recorded: MstRecordedOutcome | null,
): Tier0Mapped<ManagerStockAnswer, MstRefusalCode, MstUnavailableCode> {
  if (recorded === "not_found" && result.kind === "fallback" && result.reason === "evidence_unavailable") return { kind: "not_found" };
  return mapTier0Result(result, CODES);
}

/** The `ai.manager_stock.explain` metadata: never an id, a figure, a name or the question. */
export const auditMetadataOf = (answer: ManagerStockAnswer, { storeIds, productId }: ManagerStockExplainRequest): Record<string, unknown> => ({
  template_id: answer.templateId,
  scope_mode: storeIds.length === 0 ? ALL_IN_SCOPE : "stores",
  product_named: productId !== undefined,
});
