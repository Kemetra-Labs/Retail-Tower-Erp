/**
 * RT-1840 — sales' implementation of inventory's inverted port `INVENTORY_SALES_HISTORY`
 * (`inventory/inventory-sales-history.port.ts`), provided from a `@Global()` module that only `app.module.ts` imports.
 * Reads only sales' own tables, on the caller's client (tenant RLS) with an explicit tenant predicate.
 *
 *   - Sold: the lines (with a product) of the store's sales whose `business_date` is in the store's window, minus every
 *     sale that has a void (`sale_voids`), grouped by product and sold unit.
 *   - Returned: the return lines of the store's returns whose own `business_date` is in the window, attributed to the
 *     returned sale line's product and unit; a return of a voided sale is not counted.
 *
 * RTV-54 adds one product's stock events since an instant and its refused sales, for the stock trust rule.
 *
 * Nothing is netted or converted here: the caller decides which unit counts and subtracts the returns.
 */
import type { PoolClient } from "pg";

import type { InventorySalesHistory, ProductStockEvent, StoreDateWindow, WindowUnitsSoldRow } from "../inventory";

interface Row {
  readonly store_id: string;
  readonly product_id: string;
  readonly unit: string;
  readonly sold_quantity: string;
  readonly sold_lines: number;
  readonly returned_quantity: string;
  readonly returned_lines: number;
}

const UNITS_SOLD_SQL = `
  WITH w AS (
    SELECT * FROM unnest($2::uuid[], $3::date[], $4::date[]) AS w(store_id, date_from, date_to)
  ),
  sold AS (
    SELECT s.store_id, l.tenant_product_ref AS product_id, l.unit,
           sum(l.quantity) AS quantity, count(*)::int AS lines
      FROM w
      JOIN sales s
        ON s.tenant_id = $1::uuid AND s.store_id = w.store_id
       AND s.business_date BETWEEN w.date_from AND w.date_to
      JOIN sale_lines l ON l.sale_id = s.id AND l.tenant_id = s.tenant_id
     WHERE l.tenant_product_ref IS NOT NULL AND ($5::uuid IS NULL OR l.tenant_product_ref = $5::uuid)
       AND NOT EXISTS (SELECT 1 FROM sale_voids v WHERE v.tenant_id = $1::uuid AND v.sale_id = s.id)
     GROUP BY s.store_id, l.tenant_product_ref, l.unit
  ),
  returned AS (
    SELECT r.store_id, l.tenant_product_ref AS product_id, l.unit,
           sum(rl.quantity) AS quantity, count(*)::int AS lines
      FROM w
      JOIN sale_returns r
        ON r.tenant_id = $1::uuid AND r.store_id = w.store_id
       AND r.business_date BETWEEN w.date_from AND w.date_to
      JOIN sale_return_lines rl ON rl.return_id = r.id AND rl.tenant_id = r.tenant_id
      JOIN sale_lines l ON l.id = rl.sale_line_id AND l.tenant_id = r.tenant_id
     WHERE l.tenant_product_ref IS NOT NULL AND ($5::uuid IS NULL OR l.tenant_product_ref = $5::uuid)
       AND NOT EXISTS (SELECT 1 FROM sale_voids v WHERE v.tenant_id = $1::uuid AND v.sale_id = r.sale_id)
     GROUP BY r.store_id, l.tenant_product_ref, l.unit
  )
  SELECT COALESCE(sold.store_id, returned.store_id)::text AS store_id,
         COALESCE(sold.product_id, returned.product_id)::text AS product_id,
         COALESCE(sold.unit, returned.unit) AS unit,
         COALESCE(sold.quantity, 0)::text AS sold_quantity,
         COALESCE(sold.lines, 0) AS sold_lines,
         COALESCE(returned.quantity, 0)::text AS returned_quantity,
         COALESCE(returned.lines, 0) AS returned_lines
    FROM sold
    FULL JOIN returned
      ON returned.store_id = sold.store_id AND returned.product_id = sold.product_id AND returned.unit = sold.unit
   ORDER BY 1, 2, 3`;

/**
 * RTV-54: every line of the product ($3) at the store ($2) that was sold, voided or returned in `($4, $5]` ($5 null = no
 * end). Starts from the product's lines (`idx_sale_lines_tenant_product`). A zero line moves no stock.
 */
const STOCK_EVENTS_SQL = `
  WITH pl AS (
    SELECT l.id, l.sale_id
      FROM sale_lines l
     WHERE l.tenant_id = $1::uuid AND l.tenant_product_ref = $3::uuid AND l.store_id = $2::uuid AND l.quantity <> 0
  )
  SELECT 'sale' AS event_type, s.id::text AS event_ref_id, pl.id::text AS sale_line_id
    FROM pl JOIN sales s ON s.id = pl.sale_id AND s.tenant_id = $1::uuid
   WHERE s.occurred_at > $4::timestamptz AND ($5::timestamptz IS NULL OR s.occurred_at <= $5::timestamptz)
  UNION ALL
  SELECT 'sale_void', v.id::text, pl.id::text
    FROM pl JOIN sale_voids v ON v.sale_id = pl.sale_id AND v.tenant_id = $1::uuid
   WHERE v.voided_at > $4::timestamptz AND ($5::timestamptz IS NULL OR v.voided_at <= $5::timestamptz)
  UNION ALL
  SELECT 'sale_return', r.id::text, pl.id::text
    FROM pl JOIN sale_return_lines rl ON rl.sale_line_id = pl.id AND rl.tenant_id = $1::uuid
    JOIN sale_returns r ON r.id = rl.return_id AND r.tenant_id = $1::uuid
   WHERE r.returned_at > $4::timestamptz AND ($5::timestamptz IS NULL OR r.returned_at <= $5::timestamptz)`;

/** The till's body is only searched for the product's id, here in the database: none of it leaves this statement. */
const OPEN_REFUSED_SQL = `
  SELECT EXISTS (
    SELECT 1 FROM sale_quarantine_items q
     WHERE q.tenant_id = $1::uuid AND q.store_id = $2::uuid AND q.state = 'open'
       AND (q.sale_body IS NULL OR position($3::text IN lower(q.sale_body::text)) > 0)
  ) AS found`;

/** As above, for a refused sale nobody will ever record. */
const WRITTEN_OFF_SQL = `
  SELECT EXISTS (
    SELECT 1 FROM sale_quarantine_items q
     WHERE q.tenant_id = $1::uuid AND q.store_id = $2::uuid AND q.state = 'written-off'
       AND (q.summary_occurred_at IS NULL OR q.summary_occurred_at > $4::timestamptz)
       AND (q.sale_body IS NULL OR position($3::text IN lower(q.sale_body::text)) > 0)
  ) AS found`;

interface StockEventRow {
  readonly event_type: ProductStockEvent["eventType"];
  readonly event_ref_id: string;
  readonly sale_line_id: string;
}

export const inventorySalesHistory: InventorySalesHistory = {
  async unitsSoldInWindows(
    client: PoolClient,
    tenantId: string,
    windows: readonly StoreDateWindow[],
    productId?: string,
  ): Promise<readonly WindowUnitsSoldRow[]> {
    if (windows.length === 0) return [];
    const r = await client.query<Row>(UNITS_SOLD_SQL, [
      tenantId,
      windows.map((w) => w.storeId),
      windows.map((w) => w.from),
      windows.map((w) => w.to),
      productId ?? null,
    ]);
    return r.rows.map((row) => ({
      storeId: row.store_id,
      productId: row.product_id,
      unit: row.unit,
      soldQuantity: row.sold_quantity,
      soldLines: row.sold_lines,
      returnedQuantity: row.returned_quantity,
      returnedLines: row.returned_lines,
    }));
  },

  async hasStockEvents(client, tenantId, q) {
    const r = await client.query<{ found: boolean }>(`SELECT EXISTS (${STOCK_EVENTS_SQL}) AS found`, [
      tenantId,
      q.storeId,
      q.productId,
      q.after,
      q.until,
    ]);
    return r.rows[0]?.found === true;
  },

  async stockEvents(client, tenantId, q) {
    const r = await client.query<StockEventRow>(STOCK_EVENTS_SQL, [tenantId, q.storeId, q.productId, q.after, q.until]);
    return r.rows.map((row) => ({ eventType: row.event_type, eventRefId: row.event_ref_id, saleLineId: row.sale_line_id }));
  },

  async hasOpenRefusedSale(client, tenantId, storeId, productId) {
    const r = await client.query<{ found: boolean }>(OPEN_REFUSED_SQL, [tenantId, storeId, productId.toLowerCase()]);
    return r.rows[0]?.found === true;
  },

  async hasWrittenOffSale(client, tenantId, storeId, productId, after) {
    const r = await client.query<{ found: boolean }>(WRITTEN_OFF_SQL, [tenantId, storeId, productId.toLowerCase(), after]);
    return r.rows[0]?.found === true;
  },
};
