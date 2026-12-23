/**
 * RTV-37 — sales' implementation of inventory's inverted port `INVENTORY_COUNT_SALES` (`inventory/count-sales.port.ts`).
 * Reads only `sales` and `sale_lines`, on the caller's client (tenant RLS) with an explicit tenant predicate.
 */
import type { InventoryCountSales } from "../inventory";

export const inventoryCountSales: InventoryCountSales = {
  async saleFacts(client, tenantId, saleIds) {
    if (saleIds.length === 0) return [];
    const r = await client.query<{
      id: string;
      received_at: Date;
      occurred_at: Date;
      paid_at: Date | null;
      device_id: string | null;
    }>(
      `SELECT id, received_at, occurred_at, device_id,
              CASE WHEN receipt_settled_at IS NULL THEN NULL ELSE LEAST(receipt_settled_at, occurred_at) END AS paid_at
         FROM sales
        WHERE tenant_id = $1::uuid AND id = ANY($2::uuid[])`,
      [tenantId, saleIds],
    );
    return r.rows.map((s) => ({
      saleId: s.id,
      receivedAt: s.received_at,
      occurredAt: s.occurred_at,
      paidAt: s.paid_at,
      deviceId: s.device_id,
    }));
  },

  async productsOnUnappliedSales(client, tenantId, storeId, productIds) {
    const r = await client.query<{ product: string }>(
      `SELECT DISTINCT l.tenant_product_ref AS product
         FROM sales s
         JOIN sale_lines l ON l.sale_id = s.id
        WHERE s.tenant_id = $1::uuid AND s.store_id = $2::uuid
          AND (s.processed_at IS NULL OR s.tracking_status = 'tracking_unresolved')
          AND l.tenant_product_ref = ANY($3::uuid[])`,
      [tenantId, storeId, productIds],
    );
    return r.rows.map((x) => x.product);
  },
};
