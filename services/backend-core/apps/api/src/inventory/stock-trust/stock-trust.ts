/**
 * RTV-54, RTV-61 — whether the recorded stock of a product at a store can be trusted, and the first reason when it cannot
 * (`StockTrust` in `inventory/reorder-suggestions.yaml`). Read only. A page of a list and the explanation of one product
 * are answered by the same statements, over many pairs or one, so they cannot disagree.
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
 * the count had not seen must also be dated after the store's day of the count, or the goods may have moved before it. A
 * sale nobody judged is placed by when it was PAID (a till that lost power finishes it at its next start) and by its till's
 * clock, as RTV-37 places a late sale (`mayHaveBeenCounted`); what the session itself found late, and nobody compensated,
 * is unclear whatever the till reports today. An immediate count has no snapshot but wrote down the stock it saw, which must be the sum of what
 * was received by then; and it compares the shelf with every status together, so stock that was not sellable makes it unclear.
 *
 * THE CALLER'S TRANSACTION MUST SEE ONE SNAPSHOT (`oneSnapshot`): the steps below, and the figure they judge, are separate
 * statements, and a count, an upload or a till report that commits between two of them would be seen by one only.
 *
 * Instants cross JavaScript as text with microseconds, never as `Date`: a sale in the same millisecond must not slip.
 */
import type { PoolClient } from 'pg';

import { trackingModesOfProducts } from '../../catalog';
import { readDeviceClocks } from '../../device-health';
import type { InventoryCountSales } from '../count-sales.port';
import type { InventoryOpenQuarantine } from '../count-open-quarantine.port';
import { readBarrierInputs, reportsUnsettledEvents } from '../count-sessions/count-barrier';
import { mayHaveBeenCounted } from '../count-sessions/count-order';
import type { InventoryErpStockGaps } from '../inventory-erp-stock-gaps.port';
import type { InventoryPurchaseDates } from '../inventory-purchase-dates.port';
import type { InventorySalesHistory } from '../inventory-sales-history.port';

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
  readonly countSales: InventoryCountSales;
}

export interface StockPair {
  readonly storeId: string;
  readonly productId: string;
}

export interface TrustPair extends StockPair {
  /** The store's time zone. */
  readonly timezone: string;
}

/** Sale lines checked per round trip, shared by the pairs still being checked. */
const LINE_PAGE = 4_000;

const microseconds = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

interface CountRow {
  readonly n: number;
  readonly sales_lower_stock: boolean;
  readonly newer_refused: boolean;
  readonly newer_submitted: boolean;
  /** These four are null when never counted. */
  readonly known_at: string | null;
  readonly first_counted_at: string | null;
  readonly counted_from: string | null;
  readonly counted_until: string | null;
  readonly session_id: string | null;
  readonly stock_count_id: string | null;
  readonly cut_snapshot: string | null;
  readonly submit_snapshot: string | null;
}

interface AppliedCount {
  readonly knownAt: string;
  /** When the goods were first counted: `countedFrom`, or later when a session counted them after its cut. */
  readonly firstCountedAt: string;
  readonly countedFrom: string;
  readonly countedUntil: string;
  /** Null for an immediate count. */
  readonly sessionId: string | null;
  /** The `stock_counts` row its corrections name; null for a session line without a difference. */
  readonly stockCountId: string | null;
  readonly cutSnapshot: string | null;
  readonly submitSnapshot: string | null;
}

/** Whether the tenant activated sale inventory effects (RT-427); $1 tenant. */
const SALES_LOWER_STOCK = `EXISTS (SELECT 1 FROM tenant_inventory_settings t
                  WHERE t.tenant_id = $1::uuid AND t.sale_effects_activated_at IS NOT NULL)`;

/** What `StockTrust.salesLowerStock` says, for a list that may have no row to say it on. */
export async function readSalesLowerStock(client: PoolClient, tenantId: string): Promise<boolean> {
  const r = await client.query<{ on: boolean }>(`SELECT ${SALES_LOWER_STOCK} AS on`, [tenantId]);
  return r.rows[0]?.on === true;
}

/** $1 tenant, $2 the pairs as JSON (`n` numbers them). One row per pair. */
const LAST_COUNT_SQL = `
  SELECT p.n, c.*
    FROM jsonb_to_recordset($2::jsonb) AS p(n int, "storeId" uuid, "productId" uuid)
   CROSS JOIN LATERAL (
  WITH lines AS (
    SELECT s.id AS session_id, s.state, s.cut_at, s.approved_at IS NOT NULL AS approved, l.refusal_code, l.stock_count_id,
           l.reset_after_seq, s.cut_snapshot::text AS cut_snapshot, s.submit_snapshot::text AS submit_snapshot
      FROM count_sessions s
      JOIN count_session_lines l ON l.session_id = s.id AND l.tenant_product_ref = p."productId"
     WHERE s.tenant_id = $1::uuid AND s.store_id = p."storeId" AND s.submitted_at IS NOT NULL AND s.cancelled_at IS NULL
  ),
  applied AS (
    SELECT cut_at AS known_at, NULL::timestamptz AS counted_at, session_id, stock_count_id, reset_after_seq, cut_snapshot, submit_snapshot
      FROM lines
     WHERE approved AND refusal_code IS NULL
    UNION ALL
    SELECT c.created_at, LEAST(c.counted_at, c.created_at), NULL, c.id, NULL, NULL, NULL
      FROM stock_counts c
     WHERE c.tenant_id = $1::uuid AND c.store_id = p."storeId" AND c.tenant_product_ref = p."productId"
       AND NOT EXISTS (SELECT 1 FROM lines WHERE lines.stock_count_id = c.id)
  ),
  latest AS (SELECT * FROM applied ORDER BY known_at DESC, session_id NULLS LAST LIMIT 1),
  since AS (SELECT COALESCE((SELECT known_at FROM latest), '-infinity'::timestamptz) AS known_at)
  SELECT ${SALES_LOWER_STOCK} AS sales_lower_stock,
         EXISTS (SELECT 1 FROM lines WHERE approved AND refusal_code IS NOT NULL AND cut_at > since.known_at) AS newer_refused,
         EXISTS (SELECT 1 FROM lines WHERE state = 'submitted' AND cut_at > since.known_at) AS newer_submitted,
         ${microseconds('latest.known_at')} AS known_at,
         ${microseconds('COALESCE(latest.counted_at, seen.first_at)')} AS first_counted_at,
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
               WHERE session_id = latest.session_id AND tenant_product_ref = p."productId" AND seq > latest.reset_after_seq
               ORDER BY location_id, inventory_status, seq DESC) o
    ) seen ON true
   ) c`;

/**
 * $1 tenant, $2 a page of `SaleLineSince` as JSON: the pairs with a line whose movements are not what its events need. An
 * event's movements are found by `idx_stock_movements_tenant_event`.
 */
const MISSING_MOVEMENT_SQL = `
  SELECT DISTINCT l.pair
      FROM jsonb_to_recordset($2::jsonb)
        AS l(pair int, "saleLineId" uuid, "saleId" uuid, "soldAfterFrom" boolean, "soldAfterUntil" boolean, "saleLearnedAfter" boolean,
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
                                         AND m.event_ref_id = r.id AND m.sale_line_id = l."saleLineId"))`;

/** A sale can be finished this long after it was paid (`LATE_FINISH_DAYS` of a Count Session). Bounds the search only. */
const LATE_FINISH = "interval '7 days'";

/** What the last two steps read of a pair and its count, as one JSON record. */
const COUNTED_PAIRS = `
  jsonb_to_recordset($2::jsonb)
    AS p(n int, "storeId" uuid, "productId" uuid, timezone text, "knownAt" timestamptz, "countedFrom" timestamptz,
         "countedUntil" timestamptz, "sessionId" uuid, "stockCountId" uuid, "cutSnapshot" text, "submitSnapshot" text)`;

/**
 * $1 tenant, $2 `COUNTED_PAIRS`. Without a cut snapshot the received time decides what the count had seen. The count's own
 * corrections are not judged. `purchases` and `erp_rows`: the documents of the movements it had not seen and no submit
 * settled, whose dates are to be checked against `count_day`. `unjudged_sales`: the sales neither the count nor its submit
 * knew, unless stamped so long after the count that they cannot have been paid before it. `counted_gone`: a supplier return
 * approved after this count, by somebody who confirmed that the count may already have missed the goods (RTV-46).
 */
const UNCLEAR_SQL = `
  WITH judged AS (
    SELECT p.n, p."countedFrom", p."countedUntil", m.origin, m.event_type, m.event_ref_id,
           CASE WHEN m.movement_type = 'count_correction' THEN '-infinity'::timestamptz
                WHEN m.origin = 'erp_external' THEN COALESCE(i.erp_confirmed_at, m.occurred_at)
                ELSE m.occurred_at END AS happened_at,
           CASE WHEN p."cutSnapshot" IS NULL THEN m.received_at <= p."knownAt"
                ELSE pg_visible_in_snapshot(m.writer_xid, p."cutSnapshot"::pg_snapshot) END
             OR EXISTS (SELECT 1 FROM count_late_compensations c
                         WHERE c.tenant_id = m.tenant_id AND c.session_id = p."sessionId" AND c.late_effect_id = m.id) AS seen,
           EXISTS (SELECT 1 FROM count_late_event_findings l
                    WHERE l.tenant_id = m.tenant_id AND l.session_id = p."sessionId" AND l.effect_id = m.id) AS found_late,
           COALESCE(pg_visible_in_snapshot(m.writer_xid, p."submitSnapshot"::pg_snapshot), false) AS judged_at_submit,
           m.event_type = 'purchase_return'
             AND EXISTS (SELECT 1 FROM write_off_request_overlaps o
                          WHERE o.request_id = m.event_ref_id AND o.kind = 'count'
                            AND o.overlap_id IN (p."sessionId", p."stockCountId")) AS counted_gone
      FROM ${COUNTED_PAIRS}
      JOIN stock_movements m
        ON m.tenant_id = $1::uuid AND m.store_id = p."storeId" AND m.tenant_product_ref = p."productId"
       AND (m.movement_type <> 'count_correction' OR m.stock_count_id IS DISTINCT FROM p."stockCountId")
      LEFT JOIN inventory_effect_integration i ON i.effect_id = m.id AND i.tenant_id = m.tenant_id
  ),
  placed AS (
    SELECT judged.*, happened_at <= "countedUntil" AS before_counted,
           NOT seen AND NOT (judged_at_submit AND happened_at <= "countedUntil") AS open,
           COALESCE(event_type = 'sale' AND event_ref_id IS NOT NULL, false) AND NOT seen AND NOT judged_at_submit
             AND happened_at <= "countedUntil" + ${LATE_FINISH} AS unjudged_sale
      FROM judged
  )
  SELECT p.n,
         COALESCE(bool_or(CASE WHEN f.seen THEN f.happened_at > f."countedFrom"
                               ELSE f.found_late OR f.counted_gone OR (f.open AND f.before_counted AND NOT f.unjudged_sale) END), false)
           AS unclear,
         COALESCE(array_agg(f.event_ref_id::text)
                    FILTER (WHERE f.open AND f.event_type IN ('purchase_receipt', 'purchase_return')), '{}') AS purchases,
         COALESCE(array_agg(f.event_ref_id::text)
                    FILTER (WHERE f.open AND f.origin = 'erp_external' AND f.event_ref_id IS NOT NULL), '{}') AS erp_rows,
         COALESCE(array_agg(f.event_ref_id::text) FILTER (WHERE f.unjudged_sale), '{}') AS unjudged_sales,
         (p."countedUntil" AT TIME ZONE p.timezone)::date::text AS count_day
    FROM ${COUNTED_PAIRS}
    LEFT JOIN placed f ON f.n = p.n
   GROUP BY p.n, p."countedUntil", p.timezone`;

interface UnclearRow {
  readonly n: number;
  readonly unclear: boolean;
  readonly purchases: readonly string[];
  readonly erp_rows: readonly string[];
  readonly unjudged_sales: readonly string[];
  readonly count_day: string;
}

/**
 * $1 tenant, $2 `COUNTED_PAIRS` of immediate counts: those that are clear. The stock the count saw is what was received by
 * then, and all of it was sellable.
 */
const IMMEDIATE_CLEAR_SQL = `
  SELECT p.n
    FROM ${COUNTED_PAIRS}
    JOIN stock_counts c ON c.id = p."stockCountId"
    LEFT JOIN LATERAL (
      SELECT sum(b.quantity) AS quantity, bool_or(b.inventory_status <> 'sellable' AND b.quantity <> 0) AS other_status
        FROM (SELECT COALESCE(m.inventory_status, 'sellable') AS inventory_status, sum(m.quantity) AS quantity
                FROM stock_movements m
               WHERE m.tenant_id = $1::uuid AND m.store_id = p."storeId" AND m.tenant_product_ref = p."productId"
                 AND m.received_at <= c.created_at AND m.stock_count_id IS DISTINCT FROM c.id
               GROUP BY m.stock_location_id, 1) b
    ) s ON true
   WHERE COALESCE(s.quantity, 0) = c.derived_on_hand_at_count AND NOT COALESCE(s.other_status, false)`;

/** $1 tenant, $2 `COUNTED_PAIRS`: those whose recorded sellable stock is below zero. */
const BELOW_ZERO_SQL = `
  SELECT p.n
    FROM ${COUNTED_PAIRS}
    JOIN stock_movements m
      ON m.tenant_id = $1::uuid AND m.store_id = p."storeId" AND m.tenant_product_ref = p."productId"
     AND COALESCE(m.inventory_status, 'sellable') = 'sellable'
   GROUP BY p.n
  HAVING sum(m.quantity) < 0`;

/** A pair with its last count; `n` is its place in the caller's list. */
interface CountedPair extends TrustPair, AppliedCount {
  readonly n: number;
}

/** The places of the pairs a check answered yes for. */
type Found = ReadonlySet<number>;

/** `answers[i]` is the port's answer for `pairs[i]`. */
const foundBy = (pairs: readonly { readonly n: number }[], answers: readonly boolean[]): Found =>
  new Set(pairs.filter((_, i) => answers[i] !== false).map((p) => p.n));

async function numbersOf(client: PoolClient, sql: string, tenantId: string, pairs: readonly CountedPair[]): Promise<Found> {
  const r = await client.query<{ n: number }>(sql, [tenantId, JSON.stringify(pairs)]);
  return new Set(r.rows.map((row) => row.n));
}

/** The pairs whose figure lacks a sale, void or return since the count; a pair is left at its first one. */
async function withMissingMovement(client: PoolClient, sales: InventorySalesHistory, tenantId: string, pairs: readonly CountedPair[]): Promise<Found> {
  const missing = new Set<number>();
  let open = pairs.map((pair) => ({ pair, afterLineId: null as string | null }));
  while (open.length > 0) {
    const limit = Math.ceil(LINE_PAGE / open.length);
    const pages = await sales.saleLinesSince(
      client,
      tenantId,
      open.map(({ pair, afterLineId }) => ({
        storeId: pair.storeId,
        productId: pair.productId,
        learnedAfter: pair.knownAt,
        countedFrom: pair.countedFrom,
        countedUntil: pair.countedUntil,
        afterLineId,
      })),
      limit,
    );
    const lines = open.flatMap(({ pair }, i) => (pages[i] ?? []).map((line) => ({ pair: pair.n, ...line })));
    if (lines.length === 0) return missing;
    const r = await client.query<{ pair: number }>(MISSING_MOVEMENT_SQL, [tenantId, JSON.stringify(lines)]);
    for (const row of r.rows) missing.add(row.pair);
    open = open.flatMap(({ pair }, i) => {
      const page = pages[i] ?? [];
      const last = page.at(-1);
      return last === undefined || page.length < limit || missing.has(pair.n) ? [] : [{ pair, afterLineId: last.saleLineId }];
    });
  }
  return missing;
}

/** The pairs with a sale among their `unjudged_sales` whose goods may have left before they were counted. */
async function withSaleBeforeCount(
  client: PoolClient,
  countSales: InventoryCountSales,
  tenantId: string,
  rows: readonly UnclearRow[],
  pairs: readonly CountedPair[],
): Promise<Found> {
  const facts = await countSales.saleFacts(client, tenantId, [...new Set(rows.flatMap((row) => row.unjudged_sales))]);
  const clocks = await readDeviceClocks(client, facts.flatMap((f) => f.deviceId ?? []));
  const sales = new Map(facts.map((f) => [f.saleId, f]));
  const countedUntil = new Map(pairs.map((p) => [p.n, new Date(p.countedUntil)]));
  const mayBeBefore = (saleId: string, lastCountAt: Date | undefined): boolean => {
    const sale = sales.get(saleId);
    if (sale === undefined || lastCountAt === undefined) return true;
    return mayHaveBeenCounted(sale, clocks.get(sale.deviceId ?? '') ?? null, lastCountAt);
  };
  return new Set(
    rows.filter((row) => row.unjudged_sales.some((saleId) => mayBeBefore(saleId, countedUntil.get(row.n)))).map((row) => row.n),
  );
}

async function withUnclearCount(client: PoolClient, ports: StockTrustPorts, tenantId: string, pairs: readonly CountedPair[]): Promise<Found> {
  const r = await client.query<UnclearRow>(UNCLEAR_SQL, [tenantId, JSON.stringify(pairs)]);
  const bought = r.rows.filter((row) => row.purchases.length > 0);
  const imported = r.rows.filter((row) => row.erp_rows.length > 0);
  const documents = bought.map((row) => ({ documentIds: row.purchases, day: row.count_day }));
  const entries = imported.map((row) => ({ rowIds: row.erp_rows, day: row.count_day }));
  const boughtEarly = documents.length === 0 ? [] : await ports.purchaseDates.anyDatedOnOrBefore(client, tenantId, documents);
  const importedEarly = entries.length === 0 ? [] : await ports.erpGaps.anyPostedOnOrBefore(client, tenantId, entries);
  const immediate = pairs.filter((p) => p.sessionId === null);
  const clear = immediate.length === 0 ? new Set<number>() : await numbersOf(client, IMMEDIATE_CLEAR_SQL, tenantId, immediate);
  return new Set([
    ...r.rows.filter((row) => row.unclear).map((row) => row.n),
    ...foundBy(bought, boughtEarly),
    ...foundBy(imported, importedEarly),
    ...(await withSaleBeforeCount(client, ports.countSales, tenantId, r.rows, pairs)),
    ...immediate.filter((p) => !clear.has(p.n)).map((p) => p.n),
  ]);
}

function appliedCountOf(row: CountRow): AppliedCount | null {
  if (row.known_at === null || row.first_counted_at === null || row.counted_from === null || row.counted_until === null) return null;
  return {
    knownAt: row.known_at,
    firstCountedAt: row.first_counted_at,
    countedFrom: row.counted_from,
    countedUntil: row.counted_until,
    sessionId: row.session_id,
    stockCountId: row.stock_count_id,
    cutSnapshot: row.cut_snapshot,
    submitSnapshot: row.submit_snapshot,
  };
}

/**
 * The pairs of a store where a till reports sales, voids or returns the server has not settled. A till last heard before
 * the goods were counted reported only what had happened by then; if that is uploaded later, `withUnclearCount` finds it.
 */
async function withWaitingTill(client: PoolClient, pairs: readonly CountedPair[]): Promise<Found> {
  const waiting = new Set<number>();
  for (const storeId of new Set(pairs.map((p) => p.storeId))) {
    const { devices } = await readBarrierInputs(client, storeId);
    const heard = devices.flatMap((d) => (reportsUnsettledEvents(d) && d.lastSeenAt !== null ? [d.lastSeenAt.getTime()] : []));
    for (const p of pairs) {
      if (p.storeId === storeId && heard.some((at) => at >= Date.parse(p.countedFrom))) waiting.add(p.n);
    }
  }
  return waiting;
}

/** The reason a pair fails before its count is compared with anything, or null. */
function reasonBeforeCount(row: CountRow, tracked: boolean): StockTrustReason | null {
  if (tracked) return 'tracked_product';
  if (row.newer_refused) return 'last_count_not_applied';
  if (row.newer_submitted) return 'count_waiting_for_approval';
  return appliedCountOf(row) === null ? 'never_counted' : null;
}

/** The first reason of each pair that has one. Each step reads only the pairs that no step before it refused. */
async function firstReasons(
  client: PoolClient,
  ports: StockTrustPorts,
  tenantId: string,
  pairs: readonly TrustPair[],
  rows: readonly CountRow[],
): Promise<ReadonlyMap<number, StockTrustReason>> {
  const modes = await trackingModesOfProducts(client, [...new Set(pairs.map((p) => p.productId))]);
  const reasons = new Map<number, StockTrustReason>();
  let open: CountedPair[] = [];
  for (const row of rows) {
    const pair = pairs[row.n];
    if (pair === undefined) continue;
    const mode = modes.get(pair.productId);
    const reason = reasonBeforeCount(row, mode !== undefined && mode !== 'none');
    const count = appliedCountOf(row);
    if (reason !== null) reasons.set(row.n, reason);
    else if (count !== null) open.push({ n: row.n, ...pair, ...count });
  }
  const salesLowerStock = rows[0]?.sales_lower_stock === true;
  const since = (p: CountedPair) => ({ storeId: p.storeId, productId: p.productId, after: p.countedFrom });
  // A sale refused after the cut and before the first count had left the shelf, and no submit passes while it is open.
  const sinceCounted = (p: CountedPair) => ({ ...since(p), after: p.firstCountedAt });
  const steps: readonly (readonly [StockTrustReason, (left: readonly CountedPair[]) => Promise<Found>])[] = [
    [salesLowerStock ? 'sales_not_in_stock' : 'sales_do_not_lower_stock', (left) => withMissingMovement(client, ports.sales, tenantId, left)],
    ['sale_held_back', async (left) => foundBy(left, await ports.quarantine.mayHoldProductSince(client, tenantId, left.map(sinceCounted)))],
    ['sales_waiting_on_till', (left) => withWaitingTill(client, left)],
    ['erp_movement_not_in_stock', async (left) => foundBy(left, await ports.erpGaps.hasUnrecordedRowSince(client, tenantId, left.map(since)))],
    ['count_unclear', (left) => withUnclearCount(client, ports, tenantId, left)],
    ['stock_below_zero', (left) => numbersOf(client, BELOW_ZERO_SQL, tenantId, left)],
  ];
  for (const [reason, check] of steps) {
    if (open.length === 0) break;
    const found = await check(open);
    for (const n of found) reasons.set(n, reason);
    open = open.filter((p) => !found.has(p.n));
  }
  return reasons;
}

/**
 * The trust of each pair, in the order given. Runs on the caller's client, in the caller's `oneSnapshot` tenant-context
 * transaction (RLS). The caller checked the stores' scope.
 */
export async function readStockTrust(
  client: PoolClient,
  ports: StockTrustPorts,
  tenantId: string,
  pairs: readonly TrustPair[],
): Promise<readonly StockTrust[]> {
  if (pairs.length === 0) return [];
  const r = await client.query<CountRow>(LAST_COUNT_SQL, [tenantId, JSON.stringify(pairs.map((p, n) => ({ n, ...p })))]);
  const rows = new Map(r.rows.map((row) => [row.n, row]));
  const reasons = await firstReasons(client, ports, tenantId, pairs, r.rows);
  return pairs.map((_, n) => {
    const row = rows.get(n);
    if (row === undefined) throw new Error('stock-trust: the count statement returned no row for a pair');
    const reason = reasons.get(n) ?? null;
    return {
      state: reason === null ? 'trusted' : 'not_trusted',
      reason,
      salesLowerStock: row.sales_lower_stock,
      lastCountedAt: row.first_counted_at === null ? null : new Date(row.first_counted_at).toISOString(),
    };
  });
}
