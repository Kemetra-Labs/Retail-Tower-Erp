/**
 * RTV-20 B3 — reads the keys and events of a store pricing projection, on the caller's client in
 * its tenant transaction. Rows visible at a revision stay visible at it (0121: a row is only ever
 * ended by a later revision, never edited), so the pages of one projection agree.
 */
import { setImmediate as nextTurn } from "node:timers/promises";

import type { PoolClient } from "pg";

import { loadBook, loadMemberships, SELECT_EVENT, toEvent, VISIBLE_AT, type EventRow } from "../inquiry/price-inquiry.repository";
import type { ResolutionPriceEvent } from "../resolution/types";
import { keyProjector, type ProjectedKey, type ProjectionContext } from "./projection";

/** Event rows taken from the cursor at once: each batch holds the event loop while it is decoded. */
const FETCH_ROWS = 1_000;
/** After this long a projection gives other requests a turn, before its next key. */
const MAX_TURN_MS = 20;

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
async function loadProjectionContext(client: PoolClient, key: ProjectionKey): Promise<ProjectionContext | null> {
  const { tenantId, storeId, timezone, revision, floorMs } = key;
  const book = await loadBook(client, tenantId);
  if (book === null) return null;
  const memberships = await loadMemberships(client, { tenantId, bookId: book.id, storeId, revision });
  return { store: { id: storeId, tenantId, timezone }, revision, floorMs, book, memberships };
}

/**
 * The events this Store can use (a Book event, one of its own, or one of a Zone it is ever in) of
 * the keys after `after`, in wire order of their keys. One ordered pass through a cursor, so the
 * price table is read once whatever the number of keys. The cursor ends with the transaction.
 */
async function* storeEvents(client: PoolClient, ctx: ProjectionContext, after: PriceKey | null): AsyncGenerator<ResolutionPriceEvent[]> {
  const zones = [...new Set([ctx.book.defaultZoneId, ...ctx.memberships.map((m) => m.priceZoneId)])];
  await client.query(
    `DECLARE pos_pricing_projection NO SCROLL CURSOR FOR
     ${SELECT_EVENT}
       FROM price_events e
      WHERE e.tenant_id = $1::uuid AND e.price_book_id = $2::uuid AND e.price_kind = 'regular'
        AND (e.scope = 'book' OR (e.scope = 'store' AND e.store_id = $3::uuid) OR (e.scope = 'zone' AND e.price_zone_id = ANY($4::uuid[])))
        AND ${VISIBLE_AT("e", "$5")}
        AND ($6::uuid IS NULL OR (e.product_id, e.sell_unit COLLATE "C") > ($6::uuid, $7::text))
      ORDER BY e.product_id, e.sell_unit COLLATE "C"`,
    [ctx.store.tenantId, ctx.book.id, ctx.store.id, zones, ctx.revision, after?.productId ?? null, after?.sellUnit ?? null],
  );
  for (;;) {
    const { rows } = await client.query<EventRow>(`FETCH ${FETCH_ROWS} FROM pos_pricing_projection`);
    if (rows.length > 0) yield rows.map(toEvent);
    if (rows.length < FETCH_ROWS) return;
    await nextTurn();
  }
}

/**
 * Every key after `after` that has an event this Store can use, projected, in wire order; one with
 * no segment left has a null `entry`. Stop iterating at any key. Other requests get a turn
 * between keys, every `MAX_TURN_MS`. Once per transaction: the cursor has a fixed name.
 */
export async function* projectKeys(client: PoolClient, key: ProjectionKey, after: PriceKey | null): AsyncGenerator<ProjectedKey> {
  const ctx = await loadProjectionContext(client, key);
  if (ctx === null) return;
  const project = keyProjector(ctx);
  let events: ResolutionPriceEvent[] = [];
  let turnStarted = performance.now();
  for await (const batch of storeEvents(client, ctx, after)) {
    turnStarted = performance.now();
    for (const event of batch) {
      const open = events[0];
      if (open !== undefined && (open.productId !== event.productId || open.sellUnit !== event.sellUnit)) {
        yield project(open.productId, open.sellUnit, events);
        events = [];
        if (performance.now() - turnStarted > MAX_TURN_MS) {
          await nextTurn();
          turnStarted = performance.now();
        }
      }
      events.push(event);
    }
  }
  const last = events[0];
  if (last !== undefined) yield project(last.productId, last.sellUnit, events);
}
