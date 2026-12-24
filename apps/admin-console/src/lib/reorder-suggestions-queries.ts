/**
 * RT-1841 data layer: typed wrappers over the generated `apiClient` for the Console reads of the
 * Backend-Core reorder proposals (RT-1840 contract `inventory/reorder-suggestions.yaml`,
 * 1.2.0-draft):
 *
 *   - `consoleListReorderSuggestions`: per (store, product) of the caller's scope, the velocity
 *     over the covered window, the days of cover and a suggested quantity for `target_cover_days`,
 *     shortest cover first, keyset paged. Each row says whether its stock figure can be trusted
 *     (RTV-61); one that cannot has no cover and no suggestion, and keeps its place in the order.
 *   - `consoleGetReorderExplanation` (RTV-54): for one product at one store, whether its stock
 *     figure can be trusted and what the records show about its pace, deliveries and movements.
 *
 * Boundary: only these two read-only ops are wrapped; no UI lives here. Every figure is the server's: nothing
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
export type ReorderExplanation = Schemas["ReorderExplanation"];
export type ReorderQuery = NonNullable<
  ReorderSuggestionsSchema.operations["consoleListReorderSuggestions"]["parameters"]["query"]
>;

function toResult<D>(data: D | undefined, error: unknown, response: Response): ApiResult<D> {
  // A 429's wait for the shared banner (RT-621 classifier: 30 s fallback, 1..3600).
  const limited = classifyRateLimit({
    status: response.status,
    retryAfter: response.headers.get("Retry-After"),
  });
  return { status: response.status, data, error, retryAfter: limited?.retryAfterSeconds };
}

/** GET /api/v1/inventory/reorder-suggestions: any refusal of role or store is the non-disclosing 404. */
export async function consoleListReorderSuggestions(
  query: ReorderQuery = {},
): Promise<ApiResult<ReorderSuggestionList>> {
  const { data, error, response } = await apiClient.GET("/api/v1/inventory/reorder-suggestions", {
    params: { query },
  });
  return toResult(data, error, response);
}

/**
 * GET /api/v1/inventory/reorder-suggestions/{productId}/explanation: a refusal of role or store, and
 * a product the store does not carry, are the same non-disclosing 404.
 */
export async function consoleGetReorderExplanation(
  storeId: string,
  productId: string,
): Promise<ApiResult<ReorderExplanation>> {
  const { data, error, response } = await apiClient.GET(
    "/api/v1/inventory/reorder-suggestions/{productId}/explanation",
    { params: { path: { productId }, query: { store_id: storeId } } },
  );
  return toResult(data, error, response);
}

// --- Page shape for the shared keyset plumbing --------------------------------

/** What a page says about every row on it: when it was read and for which target. */
type ReorderPageFacts = Pick<
  ReorderSuggestionList,
  "asOf" | "targetCoverDays" | "window" | "completeness" | "gaps" | "salesLowerStock"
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
