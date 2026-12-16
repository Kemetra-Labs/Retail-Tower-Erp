/**
 * RT-1841 data layer: typed wrapper over the generated `apiClient` for the one Console read of the
 * Backend-Core reorder proposals (RT-1840 contract `inventory/reorder-suggestions.yaml`,
 * 1.0.0-draft):
 *
 *   - `consoleListReorderSuggestions`: per (store, product) of the caller's scope, the velocity
 *     over the covered window, the days of cover and a suggested quantity for `target_cover_days`,
 *     shortest cover first, keyset paged.
 *
 * Boundary: ONE read-only op is wrapped; no UI lives here. Every figure is the server's: nothing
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
export type ReorderQuery = NonNullable<
  ReorderSuggestionsSchema.operations["consoleListReorderSuggestions"]["parameters"]["query"]
>;

/** GET /api/v1/inventory/reorder-suggestions: any refusal of role or store is the non-disclosing 404. */
export async function consoleListReorderSuggestions(
  query: ReorderQuery = {},
): Promise<ApiResult<ReorderSuggestionList>> {
  const { data, error, response } = await apiClient.GET("/api/v1/inventory/reorder-suggestions", {
    params: { query },
  });
  // A 429's wait for the shared banner (RT-621 classifier: 30 s fallback, 1..3600).
  const limited = classifyRateLimit({
    status: response.status,
    retryAfter: response.headers.get("Retry-After"),
  });
  return { status: response.status, data, error, retryAfter: limited?.retryAfterSeconds };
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
