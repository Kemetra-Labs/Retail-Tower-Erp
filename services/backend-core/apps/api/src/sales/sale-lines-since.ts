/**
 * RTV-54 — `INVENTORY_SALES_HISTORY.saleLinesSince` (`inventory/inventory-sales-history.port.ts`): the sale lines of
 * products at stores with a sale, a void or a return after each one's last count. Reads only sales' own tables, on
 * the caller's client (tenant RLS) with an explicit tenant predicate; served by `idx_sale_lines_tenant_product`.
 *
 * "Sold" is when the goods left: when the sale was paid, if its till finished it only later (RTV-37).
 * "Received" is the server's time: `sales.received_at`, `sale_voids.created_at`, `sale_returns.created_at`.
 */
import type { PoolClient } from "pg";

import type { SaleLineSince, SaleLinesSinceQuery } from "../inventory";

interface Row {
  readonly n: number;
  readonly sale_line_id: string;
  readonly sale_id: string;
  readonly sold_after_from: boolean;
  readonly sold_after_until: boolean;
  readonly sale_learned_after: boolean;
  readonly void_id: string | null;
  readonly voided_after: boolean;
  readonly return_ids: string[];
}

/** $1 tenant, $2 the queries as JSON (`n` numbers them), $3 the lines per query. */
const SALE_LINES_SINCE_SQL = `
  SELECT q.n, f.*
    FROM jsonb_to_recordset($2::jsonb)
      AS q(n int, "storeId" uuid, "productId" uuid, "learnedAfter" timestamptz, "countedFrom" timestamptz,
           "countedUntil" timestamptz, "afterLineId" uuid)
   CROSS JOIN LATERAL (
     SELECT l.id::text AS sale_line_id, s.id::text AS sale_id,
            (LEAST(s.receipt_settled_at, s.occurred_at) > q."countedFrom") AS sold_after_from,
            (LEAST(s.receipt_settled_at, s.occurred_at) > q."countedUntil") AS sold_after_until,
            (s.received_at > q."learnedAfter" OR s.occurred_at > q."countedFrom") AS sale_learned_after,
            v.id::text AS void_id,
            COALESCE(v.created_at > q."countedFrom", false) AS voided_after,
            COALESCE(r.ids, '{}'::text[]) AS return_ids
       FROM sale_lines l
       JOIN sales s ON s.id = l.sale_id AND s.tenant_id = l.tenant_id
       LEFT JOIN sale_voids v ON v.sale_id = s.id AND v.tenant_id = s.tenant_id
       LEFT JOIN LATERAL (
         SELECT array_agg(sr.id::text) AS ids
           FROM sale_return_lines rl
           JOIN sale_returns sr ON sr.id = rl.return_id AND sr.tenant_id = rl.tenant_id
          WHERE rl.sale_line_id = l.id AND rl.tenant_id = l.tenant_id AND sr.created_at > q."countedFrom"
       ) r ON true
      WHERE l.tenant_id = $1::uuid AND l.store_id = q."storeId" AND l.tenant_product_ref = q."productId" AND l.quantity <> 0
        AND (q."afterLineId" IS NULL OR l.id > q."afterLineId")
        AND (s.received_at > q."learnedAfter" OR s.occurred_at > q."countedFrom" OR v.created_at > q."countedFrom"
             OR r.ids IS NOT NULL)
      ORDER BY l.id
      LIMIT $3
   ) f
   ORDER BY q.n, f.sale_line_id::uuid`;

export async function saleLinesSince(
  client: PoolClient,
  tenantId: string,
  queries: readonly SaleLinesSinceQuery[],
  limit: number,
): Promise<readonly (readonly SaleLineSince[])[]> {
  const r = await client.query<Row>(SALE_LINES_SINCE_SQL, [tenantId, JSON.stringify(queries.map((q, n) => ({ n, ...q }))), limit]);
  const pages: SaleLineSince[][] = queries.map(() => []);
  for (const row of r.rows) {
    pages[row.n]?.push({
      saleLineId: row.sale_line_id,
      saleId: row.sale_id,
      soldAfterFrom: row.sold_after_from,
      soldAfterUntil: row.sold_after_until,
      saleLearnedAfter: row.sale_learned_after,
      voidId: row.void_id,
      voidedAfter: row.voided_after,
      returnIds: row.return_ids,
    });
  }
  return pages;
}
