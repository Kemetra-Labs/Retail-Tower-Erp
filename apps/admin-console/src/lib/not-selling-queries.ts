/**
 * RTV-143 data layer: the typed wrapper over the generated `apiClient` for
 * `consoleListNotSellingStock` (`inventory/not-selling.yaml`): per (store, product) with recorded
 * sellable stock and no net sale in the server's window, in the server's order, keyset paged.
 *
 * Read only; no UI. Every figure is the server's: nothing here sorts, sums or derives (UX-13.5).
 */
import { apiClient } from "@/generated/client";
import type { NotSellingSchema } from "@/generated/schema";
import { resultOf } from "@/lib/api-result";
import type { ApiResult } from "@/lib/backend-envelope";

type Schemas = NotSellingSchema.components["schemas"];

export type NotSellingList = Schemas["ConsoleNotSellingList"];
export type NotSellingRow = Schemas["NotSellingRow"];
export type StoreNotEvaluated = Schemas["StoreNotEvaluated"];
export type NotSellingQuery = NonNullable<
  NotSellingSchema.operations["consoleListNotSellingStock"]["parameters"]["query"]
>;

/** GET /api/v1/inventory/not-selling: a refusal of role or store is the non-disclosing 404. */
export async function consoleListNotSellingStock(
  query: NotSellingQuery = {},
): Promise<ApiResult<NotSellingList>> {
  return resultOf(await apiClient.GET("/api/v1/inventory/not-selling", { params: { query } }));
}

/**
 * The shared keyset plumbing takes `{ items, nextCursor }`. One item per page, so what a page says
 * beside its rows (the stores it could not judge) is kept when it has no row at all.
 */
export interface NotSellingPage {
  items: NotSellingList[];
  nextCursor: string | null;
}

export function toListPage(res: ApiResult<NotSellingList>): ApiResult<NotSellingPage> {
  const list = res.data;
  return { ...res, data: list ? { items: [list], nextCursor: list.nextCursor } : undefined };
}
