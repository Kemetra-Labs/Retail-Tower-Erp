/**
 * RTV-21 — the time limits a rollback would lose, and the instant at which something starts or ends.
 * Legacy has no time dimension (spec 044 §8.2): a price that was due to end stays, and a change due
 * while the rollback runs would be undone by it.
 */
import { localWallClockToInstant } from "../resolution/store-local-time";
import type { Queryable } from "./runs";

/** A current price or Zone membership that has an end: legacy would keep it for good. */
export interface EndingItem {
  readonly kind: "price" | "zone_membership";
  readonly scope: string | null;
  readonly storeId: string | null;
  readonly priceZoneId: string | null;
  readonly productId: string | null;
  /** The end as stored: an instant, or the Store-local wall clock. */
  readonly endsAt: string;
}

/**
 * The running prices and memberships with a later end. A store-local bound is compared with the
 * earliest and the latest wall clock on Earth, so a row near its bound may be listed, never missed.
 */
export async function endingItems(client: Queryable, tenantId: string, at: Date): Promise<EndingItem[]> {
  const r = await client.query<EndingItem>(
    // `forever` holds the prices and memberships that never end, and those followed, without a gap, by one.
    `WITH RECURSIVE forever AS (
       SELECT id, price_book_id, scope, price_zone_id, store_id, product_id, effective_from, effective_from_local
         FROM price_events
        WHERE tenant_id = $1::uuid AND state = 'active' AND effective_to IS NULL AND effective_to_local IS NULL
       UNION
       SELECT e.id, e.price_book_id, e.scope, e.price_zone_id, e.store_id, e.product_id, e.effective_from, e.effective_from_local
         FROM forever n
         JOIN price_events e
           ON e.price_book_id = n.price_book_id AND e.scope = n.scope AND e.product_id = n.product_id
          AND e.price_zone_id IS NOT DISTINCT FROM n.price_zone_id AND e.store_id IS NOT DISTINCT FROM n.store_id
          AND (n.effective_from = e.effective_to OR n.effective_from_local = e.effective_to_local)
        WHERE e.tenant_id = $1::uuid AND e.state = 'active'
     ), forever_members AS (
       SELECT id, store_id, effective_from FROM price_zone_memberships
        WHERE tenant_id = $1::uuid AND state = 'active' AND effective_to IS NULL
       UNION
       SELECT m.id, m.store_id, m.effective_from
         FROM forever_members n
         JOIN price_zone_memberships m ON m.store_id = n.store_id AND m.effective_to = n.effective_from
        WHERE m.tenant_id = $1::uuid AND m.state = 'active'
     )
     SELECT 'price'::text AS kind, scope, store_id::text AS "storeId", price_zone_id::text AS "priceZoneId",
            product_id::text AS "productId", COALESCE(effective_to::text, effective_to_local::text) AS "endsAt"
       FROM price_events e
      WHERE tenant_id = $1::uuid AND state = 'active'
        -- An end that later prices of the same key take over for good is a scheduled change, not a time
        -- limit: the change itself is listed as cancelled. A chain that ends keeps the item listed.
        AND NOT EXISTS (SELECT 1 FROM forever f WHERE f.id = e.id)
        AND ((time_basis = 'absolute' AND effective_from <= $2 AND effective_to > $2)
          OR (time_basis = 'store_local' AND effective_from_local <= ($2::timestamptz AT TIME ZONE 'UTC') + interval '14 hours'
              AND effective_to_local > ($2::timestamptz AT TIME ZONE 'UTC') - interval '12 hours'))
     UNION ALL
     SELECT 'zone_membership', NULL, store_id::text, price_zone_id::text, NULL, effective_to::text
       FROM price_zone_memberships m
      WHERE tenant_id = $1::uuid AND state = 'active' AND effective_from <= $2 AND effective_to > $2
        AND NOT EXISTS (SELECT 1 FROM forever_members f WHERE f.id = m.id)
      ORDER BY 1, 3, 5`,
    [tenantId, at],
  );
  return r.rows;
}

/**
 * The first instant after `at` at which an active price or membership starts or ends, in any Store's
 * zone, or null. A store-local bound is converted as the resolver converts it (its DST rules). Read
 * before the delta import changes those rows.
 */
export async function nextBoundary(client: Queryable, tenantId: string, at: Date, zones: readonly string[]): Promise<Date | null> {
  const absolute = await client.query<{ at: Date | null }>(
    `SELECT min(b) AS at FROM (
       SELECT unnest(ARRAY[effective_from, effective_to]) AS b FROM price_events
        WHERE tenant_id = $1::uuid AND state = 'active' AND time_basis = 'absolute'
       UNION ALL
       SELECT unnest(ARRAY[effective_from, effective_to]) FROM price_zone_memberships
        WHERE tenant_id = $1::uuid AND state = 'active') x
      WHERE b > $2`,
    [tenantId, at],
  );
  // Wall clocks within a day of `at`, or later: anything earlier has passed in every zone.
  const local = await client.query<{ ms: string }>(
    `SELECT DISTINCT round(EXTRACT(EPOCH FROM b) * 1000)::text AS ms FROM (
       SELECT unnest(ARRAY[effective_from_local, effective_to_local]) AS b FROM price_events
        WHERE tenant_id = $1::uuid AND state = 'active' AND time_basis = 'store_local') x
      WHERE b > ($2::timestamptz AT TIME ZONE 'UTC') - interval '24 hours'
      ORDER BY 1`,
    [tenantId, at],
  );
  let first: number | null = absolute.rows[0]?.at?.getTime() ?? null;
  for (const zone of new Set(zones)) {
    for (const row of local.rows) {
      const instant = localWallClockToInstant(new Date(Number(row.ms)), zone).getTime();
      if (instant > at.getTime() && (first === null || instant < first)) first = instant;
    }
  }
  return first === null ? null : new Date(first);
}
