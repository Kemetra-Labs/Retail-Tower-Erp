/**
 * RTV-21 — the time limits a rollback would lose, and the instant at which something starts or ends.
 * Legacy has no time dimension (spec 044 §8.2): a price that was due to end stays, and a change due
 * while the rollback runs would be undone by it.
 */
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
    `SELECT 'price'::text AS kind, scope, store_id::text AS "storeId", price_zone_id::text AS "priceZoneId",
            product_id::text AS "productId", COALESCE(effective_to::text, effective_to_local::text) AS "endsAt"
       FROM price_events e
      WHERE tenant_id = $1::uuid AND state = 'active'
        -- An end that a later price of the same key takes over is a scheduled change, not a time limit:
        -- the change itself is listed as cancelled.
        AND NOT EXISTS (SELECT 1 FROM price_events n
                         WHERE n.tenant_id = e.tenant_id AND n.price_book_id = e.price_book_id AND n.state = 'active'
                           AND n.scope = e.scope AND n.price_zone_id IS NOT DISTINCT FROM e.price_zone_id
                           AND n.store_id IS NOT DISTINCT FROM e.store_id AND n.product_id = e.product_id
                           AND (n.effective_from = e.effective_to OR n.effective_from_local = e.effective_to_local))
        AND ((time_basis = 'absolute' AND effective_from <= $2 AND effective_to > $2)
          OR (time_basis = 'store_local' AND effective_from_local <= ($2::timestamptz AT TIME ZONE 'UTC') + interval '14 hours'
              AND effective_to_local > ($2::timestamptz AT TIME ZONE 'UTC') - interval '12 hours'))
     UNION ALL
     SELECT 'zone_membership', NULL, store_id::text, price_zone_id::text, NULL, effective_to::text
       FROM price_zone_memberships m
      WHERE tenant_id = $1::uuid AND state = 'active' AND effective_from <= $2 AND effective_to > $2
        AND NOT EXISTS (SELECT 1 FROM price_zone_memberships n
                         WHERE n.tenant_id = m.tenant_id AND n.store_id = m.store_id AND n.state = 'active'
                           AND n.effective_from = m.effective_to)
      ORDER BY 1, 3, 5`,
    [tenantId, at],
  );
  return r.rows;
}

/**
 * The first instant after `at` at which an active price or membership starts or ends, in any Store's
 * zone, or null. Read before the delta import changes those rows.
 */
export async function nextBoundary(client: Queryable, tenantId: string, at: Date, zones: readonly string[]): Promise<Date | null> {
  const r = await client.query<{ at: Date | null }>(
    `WITH bounds AS (
       SELECT unnest(ARRAY[effective_from, effective_to]) AS b FROM price_events
        WHERE tenant_id = $1::uuid AND state = 'active' AND time_basis = 'absolute'
       UNION ALL
       SELECT unnest(ARRAY[effective_from_local, effective_to_local]) AT TIME ZONE z FROM price_events, unnest($3::text[]) AS z
        WHERE tenant_id = $1::uuid AND state = 'active' AND time_basis = 'store_local'
       UNION ALL
       SELECT unnest(ARRAY[effective_from, effective_to]) FROM price_zone_memberships
        WHERE tenant_id = $1::uuid AND state = 'active')
     SELECT min(b) AS at FROM bounds WHERE b > $2`,
    [tenantId, at, zones],
  );
  return r.rows[0]?.at ?? null;
}
