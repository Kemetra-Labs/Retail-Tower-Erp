/**
 * RT-1484 (RT-282 PR-08b) — re-exports the shared pricing loaders from `@data-pulse-2/db`
 * so `apps/api` and PR-12 sale revalidation share one row mapper and visibility rule.
 */
import type { PoolClient } from "pg";
import {
  loadPricingBook,
  loadPricingEvents,
  loadPricingMemberships,
  mapPricingEventRow,
  pricingLocalTextSql,
  pricingVisibleAtSql,
  pricingWallClock,
  SELECT_PRICING_EVENT_SQL,
  type PricingEventRow,
} from "@data-pulse-2/db";

import type { ResolutionData } from "../resolution/types";

export interface LoadedResolutionData extends ResolutionData {
  readonly changeSetOf: ReadonlyMap<string, string>;
}

export const VISIBLE_AT = pricingVisibleAtSql;
export const LOCAL_TEXT = pricingLocalTextSql;
export const wallClock = pricingWallClock;
export const SELECT_EVENT = SELECT_PRICING_EVENT_SQL;
export const toEvent = mapPricingEventRow;
export type EventRow = PricingEventRow;
export const loadBook = loadPricingBook;
export const loadMemberships = loadPricingMemberships;
export const loadEvents = loadPricingEvents;

/**
 * The pricing data of `productId` / `sellUnit` at `storeId` as known at `revision` (null: the
 * tenant has published none, so no membership or event is visible).
 */
export async function loadResolutionData(
  client: Pick<PoolClient, "query">,
  key: { tenantId: string; storeId: string; productId: string; sellUnit: string; revision: number | null },
): Promise<LoadedResolutionData> {
  const book = await loadPricingBook(client, key.tenantId);
  if (book === null || key.revision === null) return { book, memberships: [], events: [], changeSetOf: new Map() };
  const scoped = { ...key, bookId: book.id, revision: key.revision };
  const memberships = await loadPricingMemberships(client, scoped);
  const { events, changeSetOf } = await loadPricingEvents(client, { ...scoped, productIds: [key.productId] });
  return { book, memberships, events, changeSetOf };
}
