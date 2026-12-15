/**
 * RT-1835 data layer: typed wrapper over the generated `apiClient` for the one Console read of the
 * Backend-Core lost-demand record (RT-1695 contract `catalog/lost-demand.yaml`):
 *
 *   - `consoleGetLostDemandSummary`: counts of the requests the tills sent (customer asked, the
 *     store could not sell), over an inclusive business-date range of at most 92 days, grouped by
 *     item, reason, store or day.
 *
 * Boundary: ONE read-only op is wrapped (the POS capture in the same document is not); no UI lives
 * here. Same `{ status, data?, error? }` shape as `src/lib/sales-summary-queries.ts`; cookie
 * transport is on the generated client. No hand-rolled fetch.
 *
 * Error mapping: the statuses the contract documents, in the render shape the Insights surfaces
 * already handle (`SalesSummaryErrorRender`). A 400 is a range problem when the sent range breaks
 * the 92-day rule, else a field problem; 404 is non-disclosing; 429 is the shared banner; 5xx is
 * retryable with its `request_id`.
 */
import { apiClient } from "@/generated/client";
import type { LostDemandSchema } from "@/generated/schema";
import type { BackendError } from "@/lib/backend-envelope";
import {
  type SalesSummaryErrorRender,
  type SalesSummaryRangeProblem,
  mapSalesSummaryError,
} from "@/lib/sales-summary-queries";
import { isCalendarDate } from "@/lib/shiftCloseDates";

type Schemas = LostDemandSchema.components["schemas"];

// --- Generated projections (no hand-typed shapes) -----------------------------

export type LostDemandSummary = Schemas["LostDemandSummary"];
export type LostDemandRow = Schemas["LostDemandSummaryRow"];
export type LostDemandKey = Schemas["LostDemandGroupKey"];
export type LostDemandReason = Schemas["LostDemandReason"];
export type LostDemandQuery =
  LostDemandSchema.operations["consoleGetLostDemandSummary"]["parameters"]["query"];
export type LostDemandGroupBy = NonNullable<LostDemandQuery["group_by"]>;

/** `to - from <= 91`: 92 business days inclusive (the contract's bound). */
const LOST_DEMAND_MAX_SPAN_DAYS = 91;

const MS_PER_DAY = 86_400_000;

// --- Typed operation wrapper --------------------------------------------------

/** GET /api/v1/catalog/lost-demand/summary: any refusal of role or store is the non-disclosing 404. */
export async function consoleGetLostDemandSummary(query: LostDemandQuery) {
  const { data, error, response } = await apiClient.GET("/api/v1/catalog/lost-demand/summary", {
    params: { query },
  });
  return { status: response.status, data, error };
}

// --- Range check --------------------------------------------------------------

/**
 * The range rule the server enforces, for a surface that refuses before sending. Null when the range
 * is fine, or when a value is not a calendar date (that is a field problem, not a range one).
 */
export function lostDemandRangeProblem(
  range: Pick<LostDemandQuery, "from" | "to">,
): SalesSummaryRangeProblem | null {
  if (!isCalendarDate(range.from) || !isCalendarDate(range.to)) return null;
  const span =
    (Date.parse(`${range.to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / MS_PER_DAY;
  if (span < 0) return "to-before-from";
  return span > LOST_DEMAND_MAX_SPAN_DAYS ? "range-too-wide" : null;
}

// --- Typed error mapping ------------------------------------------------------

export type LostDemandErrorRender = SalesSummaryErrorRender;

export interface LostDemandErrorContext {
  status: number;
  error?: BackendError;
  /** The query that was sent; lets a 400 be told apart as a range problem. */
  query?: LostDemandQuery;
}

export function mapLostDemandError(input: LostDemandErrorContext): LostDemandErrorRender {
  if (input.status === 400) {
    const requestId = input.error?.error?.request_id;
    const problem = input.query ? lostDemandRangeProblem(input.query) : null;
    return problem ? { kind: "range", problem, requestId } : { kind: "field", requestId };
  }
  // 404, 429, 5xx, 401 and anything undocumented map exactly as the sales summary's.
  return mapSalesSummaryError({ status: input.status, error: input.error });
}
