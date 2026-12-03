/**
 * RT-1689 — maps a Gateway result to the contract's 200 body (`answer | refusal | unavailable`), or to
 * the 404 / 500 it must be instead. Pure.
 *
 *   ok                                          -> the validated `answer`
 *   declined (a preflight refusal)              -> `refusal`, family `answer`; `catalog_write_not_supported`
 *                                                  also names its `subject` and the Console `links` the
 *                                                  caller's role can open (the match is re-run: pure)
 *   evidence_unavailable + import_not_current   -> that `refusal` (the reservation was released)
 *   evidence_unavailable + not_found            -> the non-disclosing 404 (an absent batch or run)
 *   fallback not_authorized / store_out_of_scope -> the non-disclosing 404 (never a 200 body)
 *   fallback in the contract's eleven           -> `unavailable`, family `gateway`
 *   any other fallback                          -> a server fault (500)
 */
import type { AiGatewayResult } from "../gateway/ai-gateway.types";
import { mapTier0Result, type Tier0Body, type Tier0Mapped } from "../tier0/answer";
import { writeLinks } from "./mcx.access";
import { MCX_REFUSAL_CODES, MCX_UNAVAILABLE_CODES, type McxRefusalCode, type McxUnavailableCode, type McxWriteSubject } from "./mcx.constants";
import { matchCatalogRequest } from "./mcx.matcher";
import type { McxRecordedOutcome } from "./mcx.outcomes";
import type { ManagerCatalogAnswer } from "./mcx.output";
import type { McxRunParams } from "./mcx.request";

interface RefusalLink {
  readonly route: string;
  readonly labelKey: string;
}

export type CatalogExplainBody =
  | Tier0Body<ManagerCatalogAnswer, McxRefusalCode, McxUnavailableCode>
  | { readonly kind: "refusal"; readonly family: "answer"; readonly code: "catalog_write_not_supported"; readonly subject: McxWriteSubject; readonly links: readonly RefusalLink[] };

type Mapped = Tier0Mapped<ManagerCatalogAnswer, McxRefusalCode, McxUnavailableCode>;

/**
 * What the route hands `Tier0RouteKit.respond`: the shared mapping's shape (a write refusal's extra
 * `subject` and `links` ride on its refusal body, which `respond` returns unchanged).
 */
export type CatalogMapped = Mapped;

const CODES = { refusals: MCX_REFUSAL_CODES, unavailable: MCX_UNAVAILABLE_CODES };

/** A write refusal names what was asked and where a human does it (the role's screens only). */
function withWriteSubject(mapped: Mapped, params: McxRunParams): Mapped | { readonly kind: "body"; readonly body: CatalogExplainBody } {
  if (mapped.kind !== "body" || mapped.body.kind !== "refusal" || mapped.body.code !== "catalog_write_not_supported") return mapped;
  const outcome = matchCatalogRequest(params);
  if (outcome.kind !== "refusal" || outcome.subject === undefined) return mapped;
  const links = writeLinks(params.callerRole, outcome.subject, { batchId: params.batchId ?? null }).map((l) => ({ route: l.route, labelKey: l.labelKey }));
  return { kind: "body", body: { kind: "refusal", family: "answer", code: "catalog_write_not_supported", subject: outcome.subject, links } };
}

export function mapCatalogResult(
  result: AiGatewayResult<ManagerCatalogAnswer>,
  recorded: McxRecordedOutcome | null,
  params: McxRunParams,
): Tier0Mapped<ManagerCatalogAnswer, McxRefusalCode, McxUnavailableCode> | { readonly kind: "body"; readonly body: CatalogExplainBody } {
  if (recorded === "not_found" && result.kind === "fallback" && result.reason === "evidence_unavailable") return { kind: "not_found" };
  const refusal = recorded === "import_not_current" ? recorded : null;
  return withWriteSubject(mapTier0Result(result, CODES, refusal), params);
}
