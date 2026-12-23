/**
 * RTV-54 — `INVENTORY_SALES_HISTORY.saleLinesSince` (`inventory/inventory-sales-history.port.ts`): the sale lines of one
 * product at one store with a sale, a void or a return after the product's last count. Reads only sales' own tables, on
 * the caller's client (tenant RLS) with an explicit tenant predicate; served by `idx_sale_lines_tenant_product`.
 *
 * "Received" is the server's time: `sales.received_at`, `sale_voids.created_at`, `sale_returns.created_at`.
 */
import type { PoolClient } from "pg";

import type { SaleLineSince, SaleLinesSinceQuery } from "../inventory";

interface Row {
  readonly sale_line_id: string;
  readonly sale_id: string;
  readonly sold_after_from: boolean;
  readonly sold_after_until: boolean;
  readonly sale_learned_after: boolean;
  readonly void_id: string | null;
  readonly voided_after: boolean;
  readonly return_ids: string[];
}

const SALE_LINES_SINCE_SQL = `
  SELECT l.id::text AS sale_line_id, s.id::text AS sale_id,
         (s.occurred_at > $5::timestamptz) AS sold_after_from,
         (s.occurred_at > $8::timestamptz) AS sold_after_until,
         (s.received_at > $4::timestamptz OR s.occurred_at > $5::timestamptz) AS sale_learned_after,
         v.id::text AS void_id,
         COALESCE(v.created_at > $5::timestamptz, false) AS voided_after,
         COALESCE(r.ids, '{}'::text[]) AS return_ids
    FROM sale_lines l
    JOIN sales s ON s.id = l.sale_id AND s.tenant_id = l.tenant_id
    LEFT JOIN sale_voids v ON v.sale_id = s.id AND v.tenant_id = s.tenant_id
    LEFT JOIN LATERAL (
      SELECT array_agg(sr.id::text) AS ids
        FROM sale_return_lines rl
        JOIN sale_returns sr ON sr.id = rl.return_id AND sr.tenant_id = rl.tenant_id
       WHERE rl.sale_line_id = l.id AND rl.tenant_id = l.tenant_id AND sr.created_at > $5::timestamptz
    ) r ON true
   WHERE l.tenant_id = $1::uuid AND l.store_id = $2::uuid AND l.tenant_product_ref = $3::uuid AND l.quantity <> 0
     AND ($6::uuid IS NULL OR l.id > $6::uuid)
     AND (s.received_at > $4::timestamptz OR s.occurred_at > $5::timestamptz OR v.created_at > $5::timestamptz
          OR r.ids IS NOT NULL)
   ORDER BY l.id
   LIMIT $7`;

export async function saleLinesSince(
  client: PoolClient,
  tenantId: string,
  query: SaleLinesSinceQuery,
): Promise<readonly SaleLineSince[]> {
  const r = await client.query<Row>(SALE_LINES_SINCE_SQL, [
    tenantId,
    query.storeId,
    query.productId,
    query.learnedAfter,
    query.countedFrom,
    query.afterLineId,
    query.limit,
    query.countedUntil,
  ]);
  return r.rows.map((row) => ({
    saleLineId: row.sale_line_id,
    saleId: row.sale_id,
    soldAfterFrom: row.sold_after_from,
    soldAfterUntil: row.sold_after_until,
    saleLearnedAfter: row.sale_learned_after,
    voidId: row.void_id,
    voidedAfter: row.voided_after,
    returnIds: row.return_ids,
  }));
}
