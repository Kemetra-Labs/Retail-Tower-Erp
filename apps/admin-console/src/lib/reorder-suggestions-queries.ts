/**
 * RT-1841 data layer: typed wrapper over the generated `apiClient` for the Console reads of the
 * Backend-Core reorder proposals (contract `inventory/reorder-suggestions.yaml`, 1.1.0-draft):
 *
 *   - `consoleListReorderSuggestions`: per (store, product) of the caller's scope, the velocity
 *     over the covered window, the days of cover and a suggested quantity for `target_cover_days`,
 *     shortest cover first, keyset paged;
 *   - `consoleGetReorderExplanation` (RTV-54): for one product at one store, whether its recorded
 *     stock can be trusted and what the records show about why it is running out.
 *
 * Boundary: these two read-only ops are wrapped; no UI lives here. Every figure is the server's: nothing
 * here sorts, sums or derives a velocity, a cover or a quantity (UX-13.5). Same
 * `{ status, data?, error?, retryAfter? }` shape as the inventory wrappers, so the shared Stock
 * paged read plumbing types the errors. No hand-rolled fetch.
 */
import { apiClient } from "@/generated/client";
import type { ReorderSuggestionsSchema } from "@/generated/schema";
import type { ApiResult } from "@/lib/backend-envelope";
import { classifyRateLimit } from "@/lib/rate-limit";

type Schemas = ReorderSuggestionsSchema.components["schemas"];

// --- Generated projections (no hand-typed shapes) -----------------------------

export type ReorderSuggestionList = Schemas["ConsoleReorderSuggestionList"];
export type ReorderSuggestion = Schemas["ReorderSuggestion"];
export type ReorderExplanation = Schemas["ConsoleReorderExplanation"];
export type ReorderQuery = NonNullable<
  ReorderSuggestionsSchema.operations["consoleListReorderSuggestions"]["parameters"]["query"]
>;

/** A generated client answer as an `ApiResult`, with a 429's wait for the shared banner. */
function resultOf<T>(res: {
  data?: T;
  error?: unknown;
  response: Response;
}): ApiResult<T> {
  // RT-621 classifier: 30 s fallback, 1..3600.
  const limited = classifyRateLimit({
    status: res.response.status,
    retryAfter: res.response.headers.get("Retry-After"),
  });
  return {
    status: res.response.status,
    data: res.data,
    error: res.error,
    retryAfter: limited?.retryAfterSeconds,
  };
}

/** GET /api/v1/inventory/reorder-suggestions: any refusal of role or store is the non-disclosing 404. */
export async function consoleListReorderSuggestions(
  query: ReorderQuery = {},
): Promise<ApiResult<ReorderSuggestionList>> {
  return resultOf(
    await apiClient.GET("/api/v1/inventory/reorder-suggestions", { params: { query } }),
  );
}

/** GET …/explanation: a refused role, store or product is the same non-disclosing 404. */
export async function consoleGetReorderExplanation(target: {
  storeId: string;
  productId: string;
}): Promise<ApiResult<ReorderExplanation>> {
  return resultOf(
    await apiClient.GET("/api/v1/inventory/reorder-suggestions/explanation", {
      params: { query: { store_id: target.storeId, product_id: target.productId } },
    }),
  );
}

// --- Page shape for the shared keyset plumbing --------------------------------

/** What a page says about every row on it: when it was read and for which target. */
type ReorderPageFacts = Pick<
  ReorderSuggestionList,
  "asOf" | "targetCoverDays" | "window" | "completeness" | "gaps"
>;

/** One row with the facts of the page it came from (each page is computed afresh). */
export interface ReorderEntry {
  row: ReorderSuggestion;
  page: ReorderPageFacts;
}

export interface ReorderEntryPage {
  items: ReorderEntry[];
  nextCursor: string | null;
}

/** A served page as the `{ items, nextCursor }` the Stock paged read follows; errors pass through. */
export function toEntryPage(res: ApiResult<ReorderSuggestionList>): ApiResult<ReorderEntryPage> {
  const list = res.data;
  if (!list) return { ...res, data: undefined };
  const { rows, nextCursor, ...page } = list;
  return { ...res, data: { items: rows.map((row) => ({ row, page })), nextCursor } };
}
