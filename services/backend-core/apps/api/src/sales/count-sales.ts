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

  async saleLinesToAccountFor(client, tenantId, storeId, productIds, since) {
    const r = await client.query<{ sale_id: string; line_id: string; product: string; unresolved: boolean }>(
      `SELECT s.id AS sale_id, l.id AS line_id, l.tenant_product_ref AS product,
              COALESCE(s.tracking_status = 'tracking_unresolved', false) AS unresolved
         FROM sales s
         JOIN sale_lines l ON l.sale_id = s.id
        WHERE s.tenant_id = $1::uuid AND s.store_id = $2::uuid
          AND l.tenant_id = $1::uuid AND l.tenant_product_ref = ANY($3::uuid[])
          AND (s.received_at > $4::timestamptz OR s.occurred_at > $4::timestamptz OR s.processed_at > $4::timestamptz
               OR s.processed_at IS NULL OR s.tracking_status = 'tracking_unresolved')`,
      [tenantId, storeId, productIds, since],
    );
    return r.rows.map((x) => ({
      saleId: x.sale_id,
      saleLineId: x.line_id,
      productId: x.product,
      unresolved: x.unresolved,
    }));
  },
};
