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
 *     wrote no movement. `knownAt` is the Count Cut (RT-1420);
 *   - an immediate stock count that no session wrote: `knownAt` is when the server recorded it.
 * `knownAt` says which movements the count had in its figure. WHEN THE GOODS WERE COUNTED is another moment, `countedFrom`
 * to `countedUntil`: for a session its line's effective observations, which may lie before the cut or after it, one per
 * position; for an immediate count the time its author gave. `countedFrom` is never later than `knownAt`.
 *
 * NOT IN THE FIGURE. For every sale line with a sale, void or return after the count (sales owns those tables and
 * answers `saleLinesSince`), the stock movement it should have written must exist:
 *   - a sale: its `sale` movement;
 *   - a voided sale made after the goods were counted: both movements or neither, because either way they are on the shelf;
 *   - a voided sale made while they were being counted: both, and COULD NOT SEE then judges them;
 *   - an older sale voided after the count: its `sale_void` movement, because the counted shelf lacked the goods;
 *   - a return after the count: its `sale_return` movement.
 *
 * COULD NOT SEE. The figure is what was counted plus every movement the count had not seen. So a movement it had seen must
 * have happened before the goods were counted, and one it had not seen after; anything else is in the figure twice or not
 * at all. "Seen" is the snapshot of the cut (RT-1634), before snapshots the received time; what the submit judged (RTV-37)
 * is settled. A late event this session compensated (RT-1424) counts as seen. Another count's correction moves no goods, so
 * it must have been seen. A goods receipt, a supplier return and an ERPNext movement carry the time they were entered; what
 * the count had not seen must also be dated after the store's day of the count, or the goods may have moved before it. An
 * immediate count has no snapshot but wrote down the stock it saw, which must be the sum of what
 * was received by then; and it compares the shelf with every status together, so stock that was not sellable makes it unclear.
 *
 * THE CALLER'S TRANSACTION MUST SEE ONE SNAPSHOT (`oneSnapshot`): the steps below, and the figure they judge, are separate
 * statements, and a count, an upload or a till report that commits between two of them would be seen by one only.
 *
 * Instants cross JavaScript as text with microseconds, never as `Date`: a sale in the same millisecond must not slip.
 */
import type { PoolClient } from 'pg';

import { trackingModesOfProducts } from '../../catalog';
import type { InventoryOpenQuarantine } from '../count-open-quarantine.port';
import { readBarrierInputs, reportsUnsettledEvents } from '../count-sessions/count-barrier';
import type { InventoryErpStockGaps } from '../inventory-erp-stock-gaps.port';
import type { InventoryPurchaseDates } from '../inventory-purchase-dates.port';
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
  | 'erp_movement_not_in_stock'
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
  readonly purchaseDates: InventoryPurchaseDates;
}

export interface StockPair {
  readonly tenantId: string;
  readonly storeId: string;
  readonly productId: string;
}

interface TrustInput extends StockPair {
  /** The store's time zone. */
  readonly timezone: string;
}

/** Sale lines checked per round trip. */
const LINE_PAGE = 2_000;

const microseconds = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

interface CountRow {
  readonly sales_lower_stock: boolean;
  readonly newer_refused: boolean;
  readonly newer_submitted: boolean;
  /** These three are null when never counted. */
  readonly known_at: string | null;
  readonly counted_from: string | null;
  readonly counted_until: string | null;
  readonly session_id: string | null;
  readonly stock_count_id: string | null;
  readonly cut_snapshot: string | null;
  readonly submit_snapshot: string | null;
}

interface AppliedCount {
  readonly knownAt: string;
  readonly countedFrom: string;
  readonly countedUntil: string;
  /** Null for an immediate count. */
  readonly sessionId: string | null;
  /** The `stock_counts` row its corrections name; null for a session line without a difference. */
  readonly stockCountId: string | null;
  readonly cutSnapshot: string | null;
  readonly submitSnapshot: string | null;
}

/** $1 tenant, $2 store, $3 product. Always one row. */
const LAST_COUNT_SQL = `
  WITH lines AS (
    SELECT s.id AS session_id, s.state, s.cut_at, s.approved_at IS NOT NULL AS approved, l.refusal_code, l.stock_count_id,
           l.reset_after_seq, s.cut_snapshot::text AS cut_snapshot, s.submit_snapshot::text AS submit_snapshot
      FROM count_sessions s
      JOIN count_session_lines l ON l.session_id = s.id AND l.tenant_product_ref = $3::uuid
     WHERE s.tenant_id = $1::uuid AND s.store_id = $2::uuid AND s.submitted_at IS NOT NULL AND s.cancelled_at IS NULL
  ),
  applied AS (
    SELECT cut_at AS known_at, NULL::timestamptz AS counted_at, session_id, stock_count_id, reset_after_seq, cut_snapshot, submit_snapshot
      FROM lines
     WHERE approved AND refusal_code IS NULL
    UNION ALL
    SELECT c.created_at, LEAST(c.counted_at, c.created_at), NULL, c.id, NULL, NULL, NULL
      FROM stock_counts c
     WHERE c.tenant_id = $1::uuid AND c.store_id = $2::uuid AND c.tenant_product_ref = $3::uuid
       AND NOT EXISTS (SELECT 1 FROM lines WHERE lines.stock_count_id = c.id)
  ),
  latest AS (SELECT * FROM applied ORDER BY known_at DESC, session_id NULLS LAST LIMIT 1),
  since AS (SELECT COALESCE((SELECT known_at FROM latest), '-infinity'::timestamptz) AS known_at)
  SELECT EXISTS (SELECT 1 FROM tenant_inventory_settings t
                  WHERE t.tenant_id = $1::uuid AND t.sale_effects_activated_at IS NOT NULL) AS sales_lower_stock,
         EXISTS (SELECT 1 FROM lines WHERE approved AND refusal_code IS NOT NULL AND cut_at > since.known_at) AS newer_refused,
         EXISTS (SELECT 1 FROM lines WHERE state = 'submitted' AND cut_at > since.known_at) AS newer_submitted,
         ${microseconds('latest.known_at')} AS known_at,
         ${microseconds('COALESCE(latest.counted_at, LEAST(latest.known_at, seen.first_at))')} AS counted_from,
         ${microseconds('COALESCE(latest.counted_at, seen.last_at)')} AS counted_until,
         latest.session_id::text AS session_id, latest.stock_count_id::text AS stock_count_id,
         latest.cut_snapshot, latest.submit_snapshot
    FROM since
    LEFT JOIN latest ON true
    LEFT JOIN LATERAL (
      SELECT min(o.counted_at) AS first_at, max(o.counted_at) AS last_at
        FROM (SELECT DISTINCT ON (location_id, inventory_status) counted_at
                FROM count_observations
               WHERE session_id = latest.session_id AND tenant_product_ref = $3::uuid AND seq > latest.reset_after_seq
               ORDER BY location_id, inventory_status, seq DESC) o
    ) seen ON true`;

/**
 * $1 tenant, $2 a page of `SaleLineSince` as JSON: whether one line's movements are not what its events need. An event's
 * movements are found by `idx_stock_movements_tenant_event`.
 */
const MISSING_MOVEMENT_SQL = `
  SELECT EXISTS (
    SELECT 1
      FROM jsonb_to_recordset($2::jsonb)
        AS l("saleLineId" uuid, "saleId" uuid, "soldAfterFrom" boolean, "soldAfterUntil" boolean, "saleLearnedAfter" boolean,
             "voidId" uuid, "voidedAfter" boolean, "returnIds" uuid[])
     CROSS JOIN LATERAL (
       SELECT EXISTS (SELECT 1 FROM stock_movements m
                       WHERE m.tenant_id = $1::uuid AND m.event_type = 'sale' AND m.event_ref_id = l."saleId"
                         AND m.sale_line_id = l."saleLineId") AS sold,
              EXISTS (SELECT 1 FROM stock_movements m
                       WHERE m.tenant_id = $1::uuid AND m.event_type = 'sale_void' AND m.event_ref_id = l."voidId"
                         AND m.sale_line_id = l."saleLineId") AS voided
     ) w
     WHERE CASE WHEN l."voidId" IS NULL THEN l."saleLearnedAfter" AND NOT w.sold
                WHEN l."soldAfterUntil" THEN w.sold <> w.voided
                WHEN l."soldAfterFrom" THEN NOT (w.sold AND w.voided)
                ELSE l."voidedAfter" AND NOT w.voided END
        OR EXISTS (SELECT 1 FROM unnest(l."returnIds") AS r(id)
                    WHERE NOT EXISTS (SELECT 1 FROM stock_movements m
                                       WHERE m.tenant_id = $1::uuid AND m.event_type = 'sale_return'
                                         AND m.event_ref_id = r.id AND m.sale_line_id = l."saleLineId"))
  ) AS missing`;

/**
 * $4 `knownAt`, $5..$6 when the goods were counted, $7 the session, $8 the count's own `stock_counts` row, $9 the cut's
 * snapshot (null: the received time decides), $10 the submit's, $11 the store's time zone. The count's own corrections are
 * not judged. `purchases` and `erp_rows`: the documents of the movements it had not seen and no submit settled, whose dates
 * are to be checked against `count_day`.
 */
const UNCLEAR_SQL = `
  WITH judged AS (
    SELECT m.origin, m.event_type, m.event_ref_id,
           CASE WHEN m.movement_type = 'count_correction' THEN '-infinity'::timestamptz
                WHEN m.origin = 'erp_external' THEN COALESCE(i.erp_confirmed_at, m.occurred_at)
                ELSE m.occurred_at END AS happened_at,
           CASE WHEN $9::text IS NULL THEN m.received_at <= $4::timestamptz
                ELSE pg_visible_in_snapshot(m.writer_xid, $9::text::pg_snapshot) END
             OR EXISTS (SELECT 1 FROM count_late_compensations c
                         WHERE c.tenant_id = m.tenant_id AND c.session_id = $7::uuid AND c.late_effect_id = m.id) AS seen,
           COALESCE(pg_visible_in_snapshot(m.writer_xid, $10::text::pg_snapshot), false) AS judged_at_submit
      FROM stock_movements m
      LEFT JOIN inventory_effect_integration i ON i.effect_id = m.id AND i.tenant_id = m.tenant_id
     WHERE m.tenant_id = $1::uuid AND m.store_id = $2::uuid AND m.tenant_product_ref = $3::uuid
       AND (m.movement_type <> 'count_correction' OR m.stock_count_id IS DISTINCT FROM $8::uuid)
  ),
  placed AS (
    SELECT judged.*, happened_at <= $6::timestamptz AS before_counted,
           NOT seen AND NOT (judged_at_submit AND happened_at <= $6::timestamptz) AS open
      FROM judged
  )
  SELECT COALESCE(bool_or(CASE WHEN seen THEN happened_at > $5::timestamptz ELSE open AND before_counted END), false) AS unclear,
         COALESCE(array_agg(event_ref_id::text) FILTER (WHERE open AND event_type IN ('purchase_receipt', 'purchase_return')),
                  '{}') AS purchases,
         COALESCE(array_agg(event_ref_id::text) FILTER (WHERE open AND origin = 'erp_external' AND event_ref_id IS NOT NULL),
                  '{}') AS erp_rows,
         ($6::timestamptz AT TIME ZONE $11::text)::date::text AS count_day
    FROM placed`;

interface UnclearRow {
  readonly unclear: boolean;
  readonly purchases: readonly string[];
  readonly erp_rows: readonly string[];
  readonly count_day: string;
}

/** $4 the immediate count: the stock it saw is not what was received by then, or some of it was not sellable. */
const IMMEDIATE_UNCLEAR_SQL = `
  SELECT COALESCE(sum(b.quantity), 0) <> c.derived_on_hand_at_count
         OR COALESCE(bool_or(b.inventory_status <> 'sellable' AND b.quantity <> 0), false) AS unclear
    FROM stock_counts c
    LEFT JOIN LATERAL (
      SELECT m.stock_location_id, COALESCE(m.inventory_status, 'sellable') AS inventory_status, sum(m.quantity) AS quantity
        FROM stock_movements m
       WHERE m.tenant_id = $1::uuid AND m.store_id = $2::uuid AND m.tenant_product_ref = $3::uuid
         AND m.received_at <= c.created_at AND m.stock_count_id IS DISTINCT FROM c.id
       GROUP BY 1, 2
    ) b ON true
   WHERE c.id = $4::uuid
   GROUP BY c.derived_on_hand_at_count`;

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
      countedFrom: count.countedFrom,
      countedUntil: count.countedUntil,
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

async function isCountUnclear(client: PoolClient, ports: StockTrustPorts, pair: TrustInput, count: AppliedCount): Promise<boolean> {
  const ids = [pair.tenantId, pair.storeId, pair.productId];
  const r = await client.query<UnclearRow>(UNCLEAR_SQL, [
    ...ids,
    count.knownAt,
    count.countedFrom,
    count.countedUntil,
    count.sessionId,
    count.stockCountId,
    count.cutSnapshot,
    count.submitSnapshot,
    pair.timezone,
  ]);
  const moved = r.rows[0];
  if (moved?.unclear !== false) return true;
  const { purchases, erp_rows: erpRows, count_day: day } = moved;
  if (purchases.length > 0 && (await ports.purchaseDates.anyDatedOnOrBefore(client, pair.tenantId, purchases, day))) return true;
  if (erpRows.length > 0 && (await ports.erpGaps.anyPostedOnOrBefore(client, pair.tenantId, erpRows, day))) return true;
  if (count.sessionId !== null) return false;
  const seen = await client.query<{ unclear: boolean }>(IMMEDIATE_UNCLEAR_SQL, [...ids, count.stockCountId]);
  return seen.rows[0]?.unclear !== false;
}

function appliedCountOf(row: CountRow): AppliedCount | null {
  if (row.known_at === null || row.counted_from === null || row.counted_until === null) return null;
  return {
    knownAt: row.known_at,
    countedFrom: row.counted_from,
    countedUntil: row.counted_until,
    sessionId: row.session_id,
    stockCountId: row.stock_count_id,
    cutSnapshot: row.cut_snapshot,
    submitSnapshot: row.submit_snapshot,
  };
}

/**
 * Whether a till reports sales, voids or returns the server has not settled. A till last heard before the goods were
 * counted reported only what had happened by then; if that is uploaded later, `isCountUnclear` finds it.
 */
async function isTillWaiting(client: PoolClient, storeId: string, count: AppliedCount): Promise<boolean> {
  const { devices } = await readBarrierInputs(client, storeId);
  const countedFrom = Date.parse(count.countedFrom);
  return devices.some((d) => reportsUnsettledEvents(d) && d.lastSeenAt !== null && d.lastSeenAt.getTime() >= countedFrom);
}

/** The first reason not to trust the figure, or null. Each step is read only when none before it applied. */
async function firstReason(client: PoolClient, ports: StockTrustPorts, pair: TrustInput, row: CountRow): Promise<StockTrustReason | null> {
  const mode = (await trackingModesOfProducts(client, [pair.productId])).get(pair.productId);
  if (mode !== undefined && mode !== 'none') return 'tracked_product';
  if (row.newer_refused) return 'last_count_not_applied';
  if (row.newer_submitted) return 'count_waiting_for_approval';
  const count = appliedCountOf(row);
  if (count === null) return 'never_counted';
  if (await hasMissingMovement(client, ports.sales, pair, count)) {
    return row.sales_lower_stock ? 'sales_not_in_stock' : 'sales_do_not_lower_stock';
  }
  const held = { storeId: pair.storeId, productId: pair.productId, occurredAfter: count.countedFrom };
  if (await ports.quarantine.mayHoldProductSince(client, pair.tenantId, held)) return 'sale_held_back';
  if (await isTillWaiting(client, pair.storeId, count)) return 'sales_waiting_on_till';
  const erp = { storeId: pair.storeId, productId: pair.productId, after: count.countedFrom };
  if (await ports.erpGaps.hasUnrecordedRowSince(client, pair.tenantId, erp)) return 'erp_movement_not_in_stock';
  if (await isCountUnclear(client, ports, pair, count)) return 'count_unclear';
  const below = await client.query<{ below_zero: boolean }>(BELOW_ZERO_SQL, [pair.tenantId, pair.storeId, pair.productId]);
  return below.rows[0]?.below_zero === false ? null : 'stock_below_zero';
}

/** Runs on the caller's client, in the caller's `oneSnapshot` tenant-context transaction (RLS). The caller checked the store's scope. */
export async function readStockTrust(client: PoolClient, ports: StockTrustPorts, pair: TrustInput): Promise<StockTrust> {
  const r = await client.query<CountRow>(LAST_COUNT_SQL, [pair.tenantId, pair.storeId, pair.productId]);
  const row = r.rows[0];
  if (row === undefined) throw new Error('stock-trust: the count statement returned no row');
  const reason = await firstReason(client, ports, pair, row);
  return {
    state: reason === null ? 'trusted' : 'not_trusted',
    reason,
    salesLowerStock: row.sales_lower_stock,
    lastCountedAt: row.counted_from === null ? null : new Date(row.counted_from).toISOString(),
  };
}
