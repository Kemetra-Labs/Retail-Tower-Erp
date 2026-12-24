/**
 * RTV-37 — sales' implementation of inventory's inverted port `INVENTORY_COUNT_SALES` (`inventory/count-sales.port.ts`).
 * Reads only sales' own tables, on the caller's client (tenant RLS) with an explicit tenant predicate.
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
    // A line of quantity 0 never moves stock, here or in ERPNext.
    const r = await client.query<{ sale_id: string; line_id: string; product: string; unresolved: boolean; reversed: boolean }>(
      `SELECT s.id AS sale_id, l.id AS line_id, l.tenant_product_ref AS product,
              COALESCE(s.tracking_status = 'tracking_unresolved', false) AS unresolved, false AS reversed
         FROM sales s
         JOIN sale_lines l ON l.sale_id = s.id
        WHERE s.tenant_id = $1::uuid AND s.store_id = $2::uuid
          AND l.tenant_id = $1::uuid AND l.tenant_product_ref = ANY($3::uuid[]) AND l.quantity <> 0
          AND (s.received_at > $4::timestamptz OR s.occurred_at > $4::timestamptz OR s.processed_at > $4::timestamptz
               OR s.processed_at IS NULL OR s.tracking_status = 'tracking_unresolved')
       UNION ALL
       SELECT v.sale_id, l.id, l.tenant_product_ref, false, true
         FROM sale_voids v
         JOIN sale_lines l ON l.sale_id = v.sale_id
        WHERE v.tenant_id = $1::uuid AND v.store_id = $2::uuid AND v.voided_at > $4::timestamptz
          AND l.tenant_product_ref = ANY($3::uuid[]) AND l.quantity <> 0
       UNION ALL
       SELECT r.sale_id, l.id, l.tenant_product_ref, false, true
         FROM sale_returns r
         JOIN sale_return_lines rl ON rl.return_id = r.id
         JOIN sale_lines l ON l.id = rl.sale_line_id
        WHERE r.tenant_id = $1::uuid AND r.store_id = $2::uuid AND r.returned_at > $4::timestamptz
          AND l.tenant_product_ref = ANY($3::uuid[])`,
      [tenantId, storeId, productIds, since],
    );
    return r.rows.map((x) => ({
      saleId: x.sale_id,
      saleLineId: x.line_id,
      productId: x.product,
      unresolved: x.unresolved,
      reversed: x.reversed,
    }));
  },

  async processedSaleLines(client, tenantId, storeId, productIds, { learnedAfter, occurredUntil }) {
    const r = await client.query<{
      sale_id: string;
      line_id: string;
      product: string;
      quantity: string;
      occurred_at: Date;
      source_system: string;
      external_id: string;
      taken_back: Array<{ at: string; quantity: string }>;
    }>(
      `SELECT s.id AS sale_id, l.id AS line_id, l.tenant_product_ref AS product, s.occurred_at, s.source_system, s.external_id,
              (SELECT COALESCE(jsonb_agg(jsonb_build_object('at', b.at, 'quantity', trunc(b.quantity, 4)::text)), '[]'::jsonb)
                 FROM (SELECT v.voided_at AS at, sign(l.quantity) * ceil(abs(l.quantity) * 10000) / 10000 AS quantity FROM sale_voids v WHERE v.sale_id = s.id
                       UNION ALL
                       -- RTV-43: rounded on the running total, as the sold quantity is, so a full return leaves nothing.
                       SELECT t.at, sign(t.total) * ceil(abs(t.total) * 10000) / 10000
                                    - sign(t.total - t.one) * ceil(abs(t.total - t.one) * 10000) / 10000
                         FROM (SELECT r.returned_at AS at, rl.quantity AS one,
                                      sum(rl.quantity) OVER (ORDER BY r.returned_at, rl.id) AS total
                                 FROM sale_returns r JOIN sale_return_lines rl ON rl.return_id = r.id
                                WHERE r.sale_id = s.id AND rl.sale_line_id = l.id) t) b) AS taken_back,
              (sign(l.quantity) * ceil(abs(l.quantity) * 10000) / 10000)::numeric(19,4)::text AS quantity
         FROM sales s
         JOIN sale_lines l ON l.sale_id = s.id
        WHERE s.tenant_id = $1::uuid AND s.store_id = $2::uuid
          AND l.tenant_id = $1::uuid AND l.tenant_product_ref = ANY($3::uuid[]) AND l.quantity <> 0
          AND s.processed_at IS NOT NULL AND s.tracking_status IS DISTINCT FROM 'tracking_unresolved'
          AND (s.received_at > $4::timestamptz OR s.processed_at > $4::timestamptz)
          AND s.occurred_at <= $5::timestamptz
        ORDER BY l.id`,
      [tenantId, storeId, productIds, learnedAfter, occurredUntil],
    );
    return r.rows.map((x) => ({
      saleId: x.sale_id,
      saleLineId: x.line_id,
      productId: x.product,
      unresolved: false,
      reversed: false,
      quantity: x.quantity,
      occurredAt: x.occurred_at,
      sourceSystem: x.source_system,
      externalId: x.external_id,
      takenBack: x.taken_back.map((b) => ({ at: new Date(b.at), quantity: b.quantity })),
    }));
  },
};
