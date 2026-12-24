/**
 * RTV-54 — provides inventory's inverted port `INVENTORY_PURCHASE_DATES` (the business dates of purchase documents) to every
 * module.
 *
 * `@Global()` and imported ONCE, by the composition root (`app.module.ts`), like `InventorySalesHistoryModule`. A test module
 * that needs the port imports this module too.
 */
import { Global, Module } from '@nestjs/common';

import { INVENTORY_ON_ORDER, INVENTORY_PURCHASE_DATES, type InventoryOnOrder, type InventoryPurchaseDates } from '../inventory';

const inventoryPurchaseDates: InventoryPurchaseDates = {
  async anyDatedOnOrBefore(client, tenantId, queries) {
    const r = await client.query<{ found: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM goods_receipts g
                       WHERE g.tenant_id = $1::uuid AND g.id = ANY(p."documentIds") AND g.business_date <= p.day)
           OR EXISTS (SELECT 1 FROM supplier_returns s
                       WHERE s.tenant_id = $1::uuid AND s.id = ANY(p."documentIds") AND s.business_date <= p.day) AS found
         FROM jsonb_to_recordset($2::jsonb) AS p(n int, "documentIds" uuid[], day date)
        ORDER BY p.n`,
      [tenantId, JSON.stringify(queries.map(({ documentIds, day }, n) => ({ n, documentIds, day })))],
    );
    return r.rows.map((row) => row.found);
  },
};

/** RTV-86: what open purchase orders still expect. The statuses are those of migration 0168's partial index. */
const inventoryOnOrder: InventoryOnOrder = {
  async openOrderQuantities(client, tenantId, storeIds) {
    const r = await client.query<{ storeId: string; productId: string; stockingUnit: string; quantity: string }>(
      `SELECT o.store_id::text AS "storeId", l.tenant_product_ref::text AS "productId", l.stocking_unit AS "stockingUnit",
              sum(GREATEST(l.quantity - l.received_quantity, 0))::text AS quantity
         FROM purchase_orders o
         JOIN purchase_order_lines l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
        WHERE o.tenant_id = $1::uuid AND o.store_id = ANY($2::uuid[]) AND o.status IN ('open', 'partly_received')
          AND EXISTS (SELECT 1 FROM tenant_purchasing_settings s WHERE s.tenant_id = $1::uuid AND s.orders_enabled)
        GROUP BY o.store_id, l.tenant_product_ref, l.stocking_unit`,
      [tenantId, storeIds],
    );
    return r.rows;
  },
};

@Global()
@Module({
  providers: [
    { provide: INVENTORY_PURCHASE_DATES, useValue: inventoryPurchaseDates },
    { provide: INVENTORY_ON_ORDER, useValue: inventoryOnOrder },
  ],
  exports: [INVENTORY_PURCHASE_DATES, INVENTORY_ON_ORDER],
})
export class InventoryPurchaseDatesModule {}
