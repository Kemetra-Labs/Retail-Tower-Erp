/**
 * RTV-20 B3 — reads the keys and events of a store pricing projection, on the caller's client in
 * its tenant transaction. Rows visible at a revision stay visible at it (0121: a row is only ever
 * ended by a later revision, never edited), so several statements read one consistent projection.
 */
import type { PoolClient } from "pg";

import { loadBook, loadEvents, loadMemberships, VISIBLE_AT } from "../inquiry/price-inquiry.repository";
import type { ResolutionPriceEvent } from "../resolution/types";
import { keyProjector, type ProjectedKey, type ProjectionContext } from "./projection";

/** What names one projection: the pair, its floor, and the zone its local bounds are read in. */
export interface ProjectionKey {
  readonly tenantId: string;
  readonly storeId: string;
  readonly timezone: string;
  readonly revision: number;
  readonly floorMs: number;
}

export interface PriceKey {
  readonly productId: string;
  readonly sellUnit: string;
}

/** The Book and this Store's memberships, or null when the tenant has no Book (an empty projection). */
export async function loadProjectionContext(client: PoolClient, key: ProjectionKey): Promise<ProjectionContext | null> {
  const { tenantId, storeId, timezone, revision, floorMs } = key;
  const book = await loadBook(client, tenantId);
  if (book === null) return null;
  const memberships = await loadMemberships(client, { tenantId, bookId: book.id, storeId, revision });
  return { store: { id: storeId, tenantId, timezone }, revision, floorMs, book, memberships };
}

/**
 * The next `limit` price keys after `after`, in wire order, that have an event this Store can use:
 * a Book event, one of its own, or one of a Zone it is ever in.
 */
async function nextKeys(client: PoolClient, ctx: ProjectionContext, after: PriceKey | null, limit: number): Promise<PriceKey[]> {
  const zones = [...new Set([ctx.book.defaultZoneId, ...ctx.memberships.map((m) => m.priceZoneId)])];
  const r = await client.query<{ product_id: string; sell_unit: string }>(
    `SELECT DISTINCT e.product_id, e.sell_unit COLLATE "C" AS sell_unit
       FROM price_events e
      WHERE e.tenant_id = $1::uuid AND e.price_book_id = $2::uuid AND e.price_kind = 'regular'
        AND (e.scope = 'book' OR e.store_id = $3::uuid OR e.price_zone_id = ANY($4::uuid[]))
        AND ${VISIBLE_AT("e", "$5")}
        AND ($6::uuid IS NULL OR (e.product_id, e.sell_unit COLLATE "C") > ($6::uuid, $7::text))
      ORDER BY 1, 2
      LIMIT $8`,
    [ctx.store.tenantId, ctx.book.id, ctx.store.id, zones, ctx.revision, after?.productId ?? null, after?.sellUnit ?? null, limit],
  );
  return r.rows.map((row) => ({ productId: row.product_id, sellUnit: row.sell_unit }));
}

const idOf = (key: PriceKey): string => `${key.productId}|${key.sellUnit}`;

/** The events of `keys`, grouped by key, so each key is resolved against its own events only. */
async function eventsByKey(
  client: PoolClient,
  ctx: ProjectionContext,
  keys: readonly PriceKey[],
): Promise<Map<string, ResolutionPriceEvent[]>> {
  const grouped = new Map<string, ResolutionPriceEvent[]>(keys.map((k) => [idOf(k), []]));
  for (const sellUnit of new Set(keys.map((k) => k.sellUnit))) {
    const { events } = await loadEvents(client, {
      tenantId: ctx.store.tenantId,
      bookId: ctx.book.id,
      storeId: ctx.store.id,
      productIds: keys.filter((k) => k.sellUnit === sellUnit).map((k) => k.productId),
      sellUnit,
      revision: ctx.revision,
    });
    for (const event of events) grouped.get(idOf(event))?.push(event);
  }
  return grouped;
}

export interface ProjectionSlice {
  /** Each key read, in wire order; one with no segment left has a null `entry`. */
  readonly keys: Iterable<ProjectedKey>;
  /** The last key read when more follow, else null. */
  readonly next: PriceKey | null;
}

/** One slice of a projection. The keys are projected as they are iterated, so the caller can yield between them. */
export async function readSlice(
  client: PoolClient,
  ctx: ProjectionContext,
  project: ReturnType<typeof keyProjector>,
  after: PriceKey | null,
  limit: number,
): Promise<ProjectionSlice> {
  const found = await nextKeys(client, ctx, after, limit + 1);
  const keys = found.slice(0, limit);
  const events = await eventsByKey(client, ctx, keys);
  return {
    keys: (function* () {
      for (const key of keys) yield project(key.productId, key.sellUnit, events.get(idOf(key)) ?? []);
    })(),
    next: found.length > limit ? (keys[keys.length - 1] ?? null) : null,
  };
}
