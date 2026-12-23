/**
 * RTV-54 — whether the recorded stock of one product at one store can be trusted, and the first reason when it cannot
 * (`StockTrust` in `inventory/reorder-suggestions.yaml`). Read only.
 *
 * The rule: a figure is trusted only when the product was counted at the store and nothing the server knows of
 * contradicts the figure since. Never counted is never trusted. What the server cannot know (a silent till) is not a
 * reason: the reads that show the figure say so (`gaps`).
 *
 * THE LAST COUNT is the newer of
 *   - an applied Count Session line: session approved, line not refused. A line without a difference counts, though it
 *     wrote no movement. `knownAt` and `countedAt` are the Count Cut (RT-1420);
 *   - an immediate stock count that no session wrote: `knownAt` is when the server recorded it, `countedAt` the time the
 *     clerk gave, never later than `knownAt`.
 *
 * NOT IN THE FIGURE. For every sale line with a sale, void or return after the count (sales owns those tables and
 * answers `saleLinesSince`), the stock movement it should have written must exist:
 *   - a sale: its `sale` movement;
 *   - a sale made after the count and voided: both movements or neither, because either way the goods are on the shelf;
 *   - an older sale voided after the count: its `sale_void` movement, because the counted shelf lacked the goods;
 *   - a return after the count: its `sale_return` movement.
 *
 * COULD NOT SEE. A movement the count could not see, stamped at or before it, may be in the figure twice. For a session
 * "seen" is the snapshot of the submit (RTV-37) or of the cut (RT-1634), and the stamp limit is the submit: a movement
 * between cut and submit is unclear unless the submit judged it. An immediate count has only the received time; it also
 * resets to the counted number whatever moved after a back-dated `countedAt`, and it compares the shelf with every status
 * together, so stock that was not sellable makes it unclear. Count corrections, and late events settled by a
 * compensation (RT-1424), are not unclear.
 *
 * Instants cross JavaScript as text with microseconds, never as `Date`: a sale in the same millisecond must not slip.
 */
import type { PoolClient } from 'pg';

import { trackingModesOfProducts } from '../../catalog';
import type { InventoryOpenQuarantine } from '../count-open-quarantine.port';
import { readBarrierInputs, reportsUnsettledEvents } from '../count-sessions/count-barrier';
import type { InventoryErpStockGaps } from '../inventory-erp-stock-gaps.port';
import type { InventorySalesHistory, SaleLineSince } from '../inventory-sales-history.port';

/** In the order they are checked: the first that applies is the answer. */
type StockTrustReason =
  | 'tracked_product'
  | 'last_count_not_applied'
  | 'count_waiting_for_approval'
  | 'never_counted'
  | 'sales_do_not_lower_stock'
  | 'sales_not_in_stock'
  | 'sale_held_back'
  | 'sales_waiting_on_till'
  | 'delivery_not_in_stock'
  | 'count_unclear'
  | 'stock_below_zero';

/** `StockTrust` on the wire. */
export interface StockTrust {
  readonly state: 'trusted' | 'not_trusted';
  readonly reason: StockTrustReason | null;
  /** The tenant activated sale inventory effects (RT-427). */
  readonly salesLowerStock: boolean;
  readonly lastCountedAt: string | null;
}

/** The other modules' facts, through inventory's inverted ports. */
interface StockTrustPorts {
  readonly sales: InventorySalesHistory;
  readonly quarantine: InventoryOpenQuarantine;
  readonly erpGaps: InventoryErpStockGaps;
}

export interface StockPair {
  readonly tenantId: string;
  readonly storeId: string;
  readonly productId: string;
}

/** Sale lines checked per round trip. */
const LINE_PAGE = 2_000;

const microseconds = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

interface CountRow {
  readonly sales_lower_stock: boolean;
  readonly newer_refused: boolean;
  readonly newer_submitted: boolean;
  /** All null when never counted. */
  readonly known_at: string | null;
  readonly counted_at: string | null;
  /** Null too for an immediate count. */
  readonly submitted_at: string | null;
  readonly snapshot: string | null;
}

interface AppliedCount {
  readonly knownAt: string;
  readonly countedAt: string;
  /** Null for an immediate count. */
  readonly session: { readonly submittedAt: string; readonly snapshot: string | null } | null;
}

/** $1 tenant, $2 store, $3 product. Always one row. */
const LAST_COUNT_SQL = `
  WITH lines AS (
    SELECT s.state, s.cut_at, s.submitted_at, s.approved_at IS NOT NULL AS approved, l.refusal_code, l.stock_count_id,
           COALESCE(s.submit_snapshot, s.cut_snapshot)::text AS snapshot
      FROM count_sessions s
      JOIN count_session_lines l ON l.session_id = s.id AND l.tenant_product_ref = $3::uuid
     WHERE s.tenant_id = $1::uuid AND s.store_id = $2::uuid AND s.submitted_at IS NOT NULL AND s.cancelled_at IS NULL
  ),
  applied AS (
    SELECT cut_at AS known_at, cut_at AS counted_at, true AS by_session, submitted_at, snapshot
      FROM lines
     WHERE approved AND refusal_code IS NULL
    UNION ALL
    SELECT c.created_at, LEAST(c.counted_at, c.created_at), false, NULL, NULL
      FROM stock_counts c
     WHERE c.tenant_id = $1::uuid AND c.store_id = $2::uuid AND c.tenant_product_ref = $3::uuid
       AND NOT EXISTS (SELECT 1 FROM lines WHERE lines.stock_count_id = c.id)
  ),
  latest AS (SELECT * FROM applied ORDER BY known_at DESC, by_session DESC LIMIT 1),
  since AS (SELECT COALESCE((SELECT known_at FROM latest), '-infinity'::timestamptz) AS known_at)
  SELECT EXISTS (SELECT 1 FROM tenant_inventory_settings t
                  WHERE t.tenant_id = $1::uuid AND t.sale_effects_activated_at IS NOT NULL) AS sales_lower_stock,
         EXISTS (SELECT 1 FROM lines WHERE approved AND refusal_code IS NOT NULL AND cut_at > since.known_at) AS newer_refused,
         EXISTS (SELECT 1 FROM lines WHERE state = 'submitted' AND cut_at > since.known_at) AS newer_submitted,
         ${microseconds('latest.known_at')} AS known_at,
         ${microseconds('latest.counted_at')} AS counted_at,
         ${microseconds('latest.submitted_at')} AS submitted_at,
         latest.snapshot
    FROM since LEFT JOIN latest ON true`;

/**
 * $1 tenant, $2 a page of `SaleLineSince` as JSON: whether one line's movements are not what its events need. An event's
 * movements are found by `idx_stock_movements_tenant_event`.
 */
const MISSING_MOVEMENT_SQL = `
  SELECT EXISTS (
    SELECT 1
      FROM jsonb_to_recordset($2::jsonb)
        AS l("saleLineId" uuid, "saleId" uuid, "soldAfter" boolean, "saleLearnedAfter" boolean, "voidId" uuid,
             "voidLearnedAfter" boolean, "returnIds" uuid[])
     CROSS JOIN LATERAL (
       SELECT EXISTS (SELECT 1 FROM stock_movements m
                       WHERE m.tenant_id = $1::uuid AND m.event_type = 'sale' AND m.event_ref_id = l."saleId"
                         AND m.sale_line_id = l."saleLineId") AS sold,
              EXISTS (SELECT 1 FROM stock_movements m
                       WHERE m.tenant_id = $1::uuid AND m.event_type = 'sale_void' AND m.event_ref_id = l."voidId"
                         AND m.sale_line_id = l."saleLineId") AS voided
     ) w
     WHERE CASE WHEN l."voidId" IS NULL THEN l."saleLearnedAfter" AND NOT w.sold
                WHEN l."soldAfter" THEN w.sold <> w.voided
                ELSE l."voidLearnedAfter" AND NOT w.voided END
        OR EXISTS (SELECT 1 FROM unnest(l."returnIds") AS r(id)
                    WHERE NOT EXISTS (SELECT 1 FROM stock_movements m
                                       WHERE m.tenant_id = $1::uuid AND m.event_type = 'sale_return'
                                         AND m.event_ref_id = r.id AND m.sale_line_id = l."saleLineId"))
  ) AS missing`;

/** The pair's movements that could make a count unclear: no count correction, no late event already compensated. */
const JUDGED_MOVEMENTS = `
    SELECT m.received_at, m.writer_xid,
           CASE WHEN m.origin = 'erp_external' THEN COALESCE(i.erp_confirmed_at, m.occurred_at) ELSE m.occurred_at END AS stamp
      FROM stock_movements m
      LEFT JOIN inventory_effect_integration i ON i.effect_id = m.id AND i.tenant_id = m.tenant_id
     WHERE m.tenant_id = $1::uuid AND m.store_id = $2::uuid AND m.tenant_product_ref = $3::uuid
       AND m.movement_type <> 'count_correction'
       AND NOT EXISTS (SELECT 1 FROM count_late_compensations c
                        WHERE c.tenant_id = m.tenant_id AND (c.late_effect_id = m.id OR c.compensation_effect_id = m.id))`;

/** $4 the cut, $5 the submit, $6 the snapshot (null for a cut before 0146: the received time decides). */
const SESSION_UNCLEAR_SQL = `
  WITH judged AS (${JUDGED_MOVEMENTS})
  SELECT EXISTS (
    SELECT 1 FROM judged
     WHERE stamp <= $5::timestamptz
       AND CASE WHEN $6::text IS NULL THEN received_at > $4::timestamptz
                ELSE NOT pg_visible_in_snapshot(writer_xid, $6::text::pg_snapshot) END
  ) AS unclear`;

/** $4 when the immediate count was recorded, $5 the moment it was counted. */
const IMMEDIATE_UNCLEAR_SQL = `
  WITH judged AS (${JUDGED_MOVEMENTS})
  SELECT EXISTS (SELECT 1 FROM judged WHERE (received_at > $4::timestamptz) = (stamp <= $5::timestamptz))
      OR EXISTS (SELECT 1 FROM stock_movements m
                  WHERE m.tenant_id = $1::uuid AND m.store_id = $2::uuid AND m.tenant_product_ref = $3::uuid
                    AND m.received_at <= $4::timestamptz AND COALESCE(m.inventory_status, 'sellable') <> 'sellable'
                  GROUP BY m.stock_location_id, m.inventory_status
                 HAVING sum(m.quantity) <> 0) AS unclear`;

const BELOW_ZERO_SQL = `
  SELECT COALESCE(sum(m.quantity), 0) < 0 AS below_zero
    FROM stock_movements m
   WHERE m.tenant_id = $1::uuid AND m.store_id = $2::uuid AND m.tenant_product_ref = $3::uuid
     AND COALESCE(m.inventory_status, 'sellable') = 'sellable'`;

/** Whether the figure lacks a sale, void or return since the count; stops at the first one. */
async function hasMissingMovement(client: PoolClient, sales: InventorySalesHistory, pair: StockPair, count: AppliedCount): Promise<boolean> {
  let afterLineId: string | null = null;
  for (;;) {
    const lines: readonly SaleLineSince[] = await sales.saleLinesSince(client, pair.tenantId, {
      storeId: pair.storeId,
      productId: pair.productId,
      learnedAfter: count.knownAt,
      occurredAfter: count.countedAt,
      afterLineId,
      limit: LINE_PAGE,
    });
    const last = lines.at(-1);
    if (last === undefined) return false;
    const r = await client.query<{ missing: boolean }>(MISSING_MOVEMENT_SQL, [pair.tenantId, JSON.stringify(lines)]);
    if (r.rows[0]?.missing !== false) return true;
    if (lines.length < LINE_PAGE) return false;
    afterLineId = last.saleLineId;
  }
}

async function isCountUnclear(client: PoolClient, pair: StockPair, count: AppliedCount): Promise<boolean> {
  const ids = [pair.tenantId, pair.storeId, pair.productId];
  const r =
    count.session === null
      ? await client.query<{ unclear: boolean }>(IMMEDIATE_UNCLEAR_SQL, [...ids, count.knownAt, count.countedAt])
      : await client.query<{ unclear: boolean }>(SESSION_UNCLEAR_SQL, [
          ...ids,
          count.knownAt,
          count.session.submittedAt,
          count.session.snapshot,
        ]);
  return r.rows[0]?.unclear !== false;
}

function appliedCountOf(row: CountRow): AppliedCount | null {
  if (row.known_at === null || row.counted_at === null) return null;
  return {
    knownAt: row.known_at,
    countedAt: row.counted_at,
    session: row.submitted_at === null ? null : { submittedAt: row.submitted_at, snapshot: row.snapshot },
  };
}

/** The first reason not to trust the figure, or null. Each step is read only when none before it applied. */
async function firstReason(client: PoolClient, ports: StockTrustPorts, pair: StockPair, row: CountRow): Promise<StockTrustReason | null> {
  const mode = (await trackingModesOfProducts(client, [pair.productId])).get(pair.productId);
  if (mode !== undefined && mode !== 'none') return 'tracked_product';
  if (row.newer_refused) return 'last_count_not_applied';
  if (row.newer_submitted) return 'count_waiting_for_approval';
  const count = appliedCountOf(row);
  if (count === null) return 'never_counted';
  if (await hasMissingMovement(client, ports.sales, pair, count)) {
    return row.sales_lower_stock ? 'sales_not_in_stock' : 'sales_do_not_lower_stock';
  }
  // The till's report before the quarantine, as `readBarrier` (RTV-33): a till stops counting a sale only after its upload committed.
  const { devices } = await readBarrierInputs(client, pair.storeId);
  const held = { storeId: pair.storeId, productId: pair.productId, occurredAfter: count.countedAt };
  if (await ports.quarantine.mayHoldProductSince(client, pair.tenantId, held)) return 'sale_held_back';
  if (devices.some(reportsUnsettledEvents)) return 'sales_waiting_on_till';
  const erp = { storeId: pair.storeId, productId: pair.productId, after: count.countedAt };
  if (await ports.erpGaps.hasRefusedRowSince(client, pair.tenantId, erp)) return 'delivery_not_in_stock';
  if (await isCountUnclear(client, pair, count)) return 'count_unclear';
  const below = await client.query<{ below_zero: boolean }>(BELOW_ZERO_SQL, [pair.tenantId, pair.storeId, pair.productId]);
  return below.rows[0]?.below_zero === false ? null : 'stock_below_zero';
}

/** Runs on the caller's client, in the caller's tenant-context transaction (RLS). The caller checked the store's scope. */
export async function readStockTrust(client: PoolClient, ports: StockTrustPorts, pair: StockPair): Promise<StockTrust> {
  const r = await client.query<CountRow>(LAST_COUNT_SQL, [pair.tenantId, pair.storeId, pair.productId]);
  const row = r.rows[0];
  if (row === undefined) throw new Error('stock-trust: the count statement returned no row');
  const reason = await firstReason(client, ports, pair, row);
  return {
    state: reason === null ? 'trusted' : 'not_trusted',
    reason,
    salesLowerStock: row.sales_lower_stock,
    lastCountedAt: row.counted_at === null ? null : new Date(row.counted_at).toISOString(),
  };
}
