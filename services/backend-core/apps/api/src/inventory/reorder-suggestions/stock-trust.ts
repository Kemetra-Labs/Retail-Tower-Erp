/**
 * RTV-54 — can the recorded stock of one product at one store be trusted? (`inventory/reorder-suggestions.yaml`, "Stock
 * trust".) Trusted means one thing only: the product was counted, and everything the server has received since that count
 * is in the figure exactly once. It is no claim about theft, damage or a sale still on a till.
 *
 * It is NOT the RTV-40 question (do Retail Tower and ERPNext agree?): this one compares the record with the shelf, so it
 * needs the count, never ERPNext's answer.
 *
 * The count is an interval, not an instant:
 *   - an immediate count (`stock_counts`): from the earlier of its stated and its recorded time to the recorded time,
 *     because its correction is taken against the on-hand at recording, whatever `counted_at` says;
 *   - a line of an approved Count Session that was not refused: from the earlier of the cut and the first observation in
 *     force to the later of the cut and the last one, because its correction is taken against the on-hand at the cut. A
 *     line with no variance writes no `stock_counts` row, and the row a variance writes carries the approval time, so
 *     sessions are read from their own tables.
 * The count that was recorded last is the one that set the figure.
 *
 * Fails closed: the first reason found is returned, and only when none is found is the figure trusted. Reads only.
 */
import type { PoolClient } from "pg";

import type { InventoryErpStockChanges } from "../inventory-erp-stock-changes.port";
import type { InventoryPurchaseDates } from "../inventory-purchase-dates.port";
import type { InventorySalesHistory } from "../inventory-sales-history.port";

/** Why a figure is not trusted, in the order the checks run. */
export const STOCK_DISTRUST_REASONS = [
  "no_stock_record",
  "negative_stock",
  "cannot_be_counted_yet",
  "never_counted",
  "refused_sale_waiting",
  "refused_sale_written_off",
  "moved_while_counting",
  "counted_with_stock_not_for_sale",
  "sales_not_lowering_stock",
  "sold_before_sales_lowered_stock",
  "recorded_after_the_count",
  "erpnext_change_not_imported",
  "sales_missing_from_stock",
] as const;
export type StockDistrustReason = (typeof STOCK_DISTRUST_REASONS)[number];

export interface StockTrust {
  /** Null = trusted. */
  readonly reason: StockDistrustReason | null;
  readonly lastCountedAt: string | null;
}

export interface StockTrustInput {
  readonly tenantId: string;
  readonly storeId: string;
  readonly timezone: string;
  readonly productId: string;
  readonly trackingMode: string;
  readonly onHandKnown: boolean;
  /** The sellable on-hand, an exact decimal string. */
  readonly sellable: string;
  /** The tenant's sale-effects activation, null when sales do not lower stock. */
  readonly activatedAt: string | null;
}

export interface StockTrustPorts {
  readonly sales: InventorySalesHistory;
  readonly purchases: InventoryPurchaseDates;
  readonly erp: InventoryErpStockChanges;
}

/** Instants are PostgreSQL's own text, exact to the microsecond; they are only ever handed back to it. */
interface CountRow {
  readonly stock_count_id: string | null;
  readonly count_from: string;
  readonly count_to: string;
  /** The on-hand the correction was taken against was read at this instant. */
  readonly basis_at: string;
  readonly count_day: string;
  readonly shown_at: Date;
  readonly instantaneous: boolean;
  /** An immediate count, not a Count Session. */
  readonly immediate: boolean;
  /** What the session's cut could see (0146); null for an immediate count and for a session cut before 0146. */
  readonly cut_snapshot: string | null;
}

/** $1 tenant, $2 store, $3 product, $4 the store's time zone. */
const LAST_COUNT_SQL = `
  WITH counts AS (
    (SELECT c.id AS stock_count_id, LEAST(c.counted_at, c.created_at) AS count_from, c.created_at AS count_to,
            c.created_at AS basis_at, c.created_at AS recorded_at, LEAST(c.counted_at, c.created_at) AS shown_at,
            true AS immediate, NULL::pg_snapshot AS cut_snapshot
       FROM stock_counts c
      WHERE c.tenant_id = $1::uuid AND c.store_id = $2::uuid AND c.tenant_product_ref = $3::uuid
        AND NOT EXISTS (SELECT 1 FROM count_session_lines l
                         WHERE l.tenant_id = $1::uuid AND l.store_id = $2::uuid
                           AND l.tenant_product_ref = $3::uuid AND l.stock_count_id = c.id)
      ORDER BY c.created_at DESC, c.id DESC
      LIMIT 1)
    UNION ALL
    (SELECT l.stock_count_id, LEAST(s.cut_at, o.first_at), GREATEST(s.cut_at, o.last_at),
            s.cut_at, s.approved_at, GREATEST(s.cut_at, o.last_at), false, s.cut_snapshot
       FROM count_session_lines l
       JOIN count_sessions s ON s.id = l.session_id AND s.tenant_id = $1::uuid
      CROSS JOIN LATERAL (
        SELECT min(f.counted_at) AS first_at, max(f.counted_at) AS last_at
          FROM (SELECT DISTINCT ON (ob.location_id, ob.inventory_status) ob.counted_at
                  FROM count_observations ob
                 WHERE ob.session_id = l.session_id AND ob.tenant_product_ref = l.tenant_product_ref
                   AND ob.seq > l.reset_after_seq
                 ORDER BY ob.location_id, ob.inventory_status, ob.seq DESC) f
      ) o
      WHERE l.tenant_id = $1::uuid AND l.store_id = $2::uuid AND l.tenant_product_ref = $3::uuid
        AND s.approved_at IS NOT NULL AND l.refusal_code IS NULL AND o.last_at IS NOT NULL
      ORDER BY s.approved_at DESC, s.id DESC
      LIMIT 1)
  )
  SELECT stock_count_id::text, count_from::text, count_to::text, basis_at::text, shown_at,
         (count_to AT TIME ZONE $4)::date::text AS count_day, (count_from = count_to) AS instantaneous,
         immediate, cut_snapshot::text
    FROM counts
   ORDER BY recorded_at DESC
   LIMIT 1`;

/** $1 tenant, $2 store, $3 product, $4..$5 the count interval, $6 the count's own correction. */
const MOVED_BETWEEN_SQL = `
  SELECT EXISTS (
    SELECT 1 FROM stock_movements m
     WHERE m.tenant_id = $1::uuid AND m.store_id = $2::uuid AND m.tenant_product_ref = $3::uuid
       AND m.occurred_at > $4::timestamptz AND m.occurred_at <= $5::timestamptz
       AND (m.stock_count_id IS NULL OR m.stock_count_id IS DISTINCT FROM $6::uuid)
  ) AS found`;

/**
 * $1 tenant, $2 store, $3 product, $4 when an immediate count was recorded. That count is compared with the stock of
 * EVERY status, and its whole correction goes to the sellable stock (`recordStockCount`). With damaged or held stock on
 * the books, a person who counted only the shelf made the sellable figure wrong. A Count Session counts each status.
 */
const NOT_FOR_SALE_AT_SQL = `
  SELECT EXISTS (
    SELECT 1 FROM stock_movements m
     WHERE m.tenant_id = $1::uuid AND m.store_id = $2::uuid AND m.tenant_product_ref = $3::uuid
       AND m.inventory_status <> 'sellable' AND m.received_at <= $4::timestamptz
     GROUP BY m.inventory_status
    HAVING sum(m.quantity) <> 0
  ) AS found`;

/**
 * Whether movement `m` was not in the on-hand the count read. A session's cut keeps its snapshot, which is exact
 * (RT-1634): a movement still being written at the cut has an earlier `received_at` and was not seen. An immediate count
 * keeps no snapshot, so a movement being written at that very moment is missed here.
 */
const notRead = (at: string, snapshot: string): string =>
  `(CASE WHEN ${snapshot}::pg_snapshot IS NULL THEN m.received_at > ${at}::timestamptz
         ELSE NOT pg_visible_in_snapshot(m.writer_xid, ${snapshot}::pg_snapshot) END)`;

/**
 * $1 tenant, $2 store, $3 product, $4 the count's end, $5 the instant its on-hand was read, $6 its `stock_counts` row,
 * $7 the cut's snapshot.
 * Either a movement that happened by the end of the count but reached the ledger after that reading, so the count did not
 * take it into account; or another count recorded after that reading, whose correction this one applied on top of. A late
 * event a person approved a compensation for (RT-1420) is settled. A void is not a compensation: it brings the goods back.
 */
const LATE_MOVEMENT_SQL = `
  SELECT EXISTS (
    SELECT 1 FROM stock_movements m
     WHERE m.tenant_id = $1::uuid AND m.store_id = $2::uuid AND m.tenant_product_ref = $3::uuid
       AND m.occurred_at <= $4::timestamptz AND ${notRead("$5", "$7")}
       AND (m.stock_count_id IS NULL OR m.stock_count_id IS DISTINCT FROM $6::uuid)
       AND NOT EXISTS (SELECT 1 FROM count_late_compensations lc
                        WHERE lc.tenant_id = $1::uuid AND lc.late_effect_id = m.id)
  ) OR EXISTS (
    SELECT 1 FROM stock_counts c
     WHERE c.tenant_id = $1::uuid AND c.store_id = $2::uuid AND c.tenant_product_ref = $3::uuid
       AND c.created_at > $5::timestamptz AND c.id IS DISTINCT FROM $6::uuid
  ) AS found`;

/** The purchase documents and the ERPNext changes whose movement of the product was entered after the count. */
const LATER_DATED_SQL = `
  SELECT DISTINCT (m.origin = 'erp_external') AS erp,
         CASE WHEN m.origin = 'erp_external' THEN m.id ELSE m.event_ref_id END::text AS id
    FROM stock_movements m
   WHERE m.tenant_id = $1::uuid AND m.store_id = $2::uuid AND m.tenant_product_ref = $3::uuid
     AND (m.origin = 'erp_external' OR m.event_type IN ('purchase_receipt', 'purchase_return'))
     AND ${notRead("$4", "$5")}`;

/** $4..$6 the expected events (type, document, sale line): is there one the ledger has no movement for? */
const EVENT_WITHOUT_MOVEMENT_SQL = `
  SELECT EXISTS (
    SELECT 1 FROM unnest($4::text[], $5::uuid[], $6::uuid[]) AS e(event_type, event_ref_id, sale_line_id)
     WHERE NOT EXISTS (
       SELECT 1 FROM stock_movements m
        WHERE m.tenant_id = $1::uuid AND m.store_id = $2::uuid AND m.tenant_product_ref = $3::uuid
          AND m.event_type = e.event_type AND m.event_ref_id = e.event_ref_id AND m.sale_line_id = e.sale_line_id)
  ) AS found`;

async function found(client: PoolClient, sql: string, params: readonly unknown[]): Promise<boolean> {
  const r = await client.query<{ found: boolean }>(sql, [...params]);
  return r.rows[0]?.found === true;
}

/** What is wrong whatever the count says. */
function reasonBeforeCount(input: StockTrustInput): StockDistrustReason | null {
  if (!input.onHandKnown) return "no_stock_record";
  if (input.sellable.startsWith("-")) return "negative_stock";
  // Both count paths refuse a batch or serial product today, so "count it" would be advice nobody can follow.
  return input.trackingMode === "none" ? null : "cannot_be_counted_yet";
}

/** The count itself: did the product move, or was it sold, returned or voided, while it was being counted? */
async function movedWhileCounting(
  client: PoolClient,
  sales: InventorySalesHistory,
  input: StockTrustInput,
  count: CountRow,
): Promise<boolean> {
  if (count.instantaneous) return false;
  const { tenantId, storeId, productId } = input;
  const params = [tenantId, storeId, productId, count.count_from, count.count_to, count.stock_count_id];
  return (
    (await found(client, MOVED_BETWEEN_SQL, params)) ||
    (await sales.hasStockEvents(client, tenantId, { storeId, productId, after: count.count_from, until: count.count_to }))
  );
}

/** Goods the count already saw, entered after it. */
async function recordedAfterTheCount(
  client: PoolClient,
  ports: StockTrustPorts,
  input: StockTrustInput,
  count: CountRow,
): Promise<boolean> {
  const key = [input.tenantId, input.storeId, input.productId];
  if (await found(client, LATE_MOVEMENT_SQL, [...key, count.count_to, count.basis_at, count.stock_count_id, count.cut_snapshot])) return true;
  const later = await client.query<{ erp: boolean; id: string }>(LATER_DATED_SQL, [...key, count.basis_at, count.cut_snapshot]);
  const ids = (erp: boolean): string[] => later.rows.filter((r) => r.erp === erp).map((r) => r.id);
  return (
    (await ports.purchases.anyDatedOnOrBefore(client, input.tenantId, ids(false), count.count_day)) ||
    (await ports.erp.anyDatedOnOrBefore(client, input.tenantId, ids(true), count.count_day))
  );
}

/** Whether a sale, void or return line in `(after, until]` has no movement. */
async function saleMissingFromStock(
  client: PoolClient,
  sales: InventorySalesHistory,
  input: StockTrustInput,
  after: string,
  until: string | null,
): Promise<boolean> {
  const { tenantId, storeId, productId } = input;
  const events = await sales.stockEvents(client, tenantId, { storeId, productId, after, until });
  if (events.length === 0) return false;
  return await found(client, EVENT_WITHOUT_MOVEMENT_SQL, [
    tenantId,
    storeId,
    productId,
    events.map((e) => e.eventType),
    events.map((e) => e.eventRefId),
    events.map((e) => e.saleLineId),
  ]);
}

async function reasonSinceCount(
  client: PoolClient,
  ports: StockTrustPorts,
  input: StockTrustInput,
  count: CountRow,
): Promise<StockDistrustReason | null> {
  const { tenantId, storeId, productId, activatedAt } = input;
  if (await ports.sales.hasOpenRefusedSale(client, tenantId, storeId, productId)) return "refused_sale_waiting";
  if (await ports.sales.hasWrittenOffSale(client, tenantId, storeId, productId, count.count_from)) return "refused_sale_written_off";
  if (await movedWhileCounting(client, ports.sales, input, count)) return "moved_while_counting";
  if (count.immediate && (await found(client, NOT_FOR_SALE_AT_SQL, [tenantId, storeId, productId, count.basis_at]))) {
    return "counted_with_stock_not_for_sale";
  }
  if (activatedAt === null) {
    if (await ports.sales.hasStockEvents(client, tenantId, { storeId, productId, after: count.count_to, until: null })) {
      return "sales_not_lowering_stock";
    }
  } else if (await saleMissingFromStock(client, ports.sales, input, count.count_to, activatedAt)) {
    // Nothing to find when the switch is older than the count. A sale from before the switch that arrived after it did lower stock.
    return "sold_before_sales_lowered_stock";
  }
  if (await recordedAfterTheCount(client, ports, input, count)) return "recorded_after_the_count";
  if (await ports.erp.hasUnimported(client, tenantId, storeId, productId, count.count_from)) return "erpnext_change_not_imported";
  if (await saleMissingFromStock(client, ports.sales, input, count.count_to, null)) return "sales_missing_from_stock";
  return null;
}

export async function readStockTrust(client: PoolClient, ports: StockTrustPorts, input: StockTrustInput): Promise<StockTrust> {
  const r = await client.query<CountRow>(LAST_COUNT_SQL, [input.tenantId, input.storeId, input.productId, input.timezone]);
  const count = r.rows[0];
  const lastCountedAt = count === undefined ? null : count.shown_at.toISOString();
  const early = reasonBeforeCount(input);
  if (early !== null) return { reason: early, lastCountedAt };
  if (count === undefined) return { reason: "never_counted", lastCountedAt };
  return { reason: await reasonSinceCount(client, ports, input, count), lastCountedAt };
}
