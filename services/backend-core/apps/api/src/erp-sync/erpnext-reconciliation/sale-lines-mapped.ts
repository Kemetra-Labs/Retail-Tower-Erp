/**
 * 015-RESOLVE: every line of the sale resolves to a confirmed, non-retired item map (a line with no product,
 * or whose product has no such map, is unmapped). Extracted from `erpnext-reconciliation.service.ts`
 * (RT-1463) so the catalog split's before/after guard can compare it with its frozen copy.
 *
 * RT-1463: the former single statement (`sale_lines LEFT JOIN erpnext_item_map`, counting unmapped lines) is split
 * into the sales read of the lines and one item-map read of their products. A sale with no lines is mapped, as
 * before (no line is unmapped).
 */
import type { PoolClient } from "pg";

import { readPostingSaleLines } from "../../catalog";

export async function allSaleLinesMapped(client: PoolClient, saleId: string): Promise<boolean> {
  const lines = await readPostingSaleLines(client, saleId);
  if (lines.some((l) => l.tenant_product_ref === null)) return false;
  const products = [...new Set(lines.map((l) => l.tenant_product_ref as string))];
  if (products.length === 0) return true;
  const mapped = await client.query<{ tenant_product_id: string }>(
    `SELECT DISTINCT m.tenant_product_id::text AS tenant_product_id
       FROM erpnext_item_map m
      WHERE m.tenant_product_id = ANY($1::uuid[])
        AND m.state = 'confirmed'
        AND m.retired_at IS NULL`,
    [products],
  );
  const found = new Set(mapped.rows.map((r) => r.tenant_product_id));
  return products.every((p) => found.has(p));
}
