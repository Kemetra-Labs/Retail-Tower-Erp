/**
 * RTV-54 — provides inventory's inverted port `INVENTORY_PURCHASE_DATES` (the business dates of purchase documents) to every
 * module.
 *
 * `@Global()` and imported ONCE, by the composition root (`app.module.ts`), like `InventorySalesHistoryModule`. A test module
 * that needs the port imports this module too.
 */
import { Global, Module } from '@nestjs/common';

import { INVENTORY_PURCHASE_DATES, type InventoryPurchaseDates } from '../inventory';

const inventoryPurchaseDates: InventoryPurchaseDates = {
  async anyDatedOnOrBefore(client, tenantId, documentIds, day) {
    const r = await client.query<{ found: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM goods_receipts g
                       WHERE g.tenant_id = $1::uuid AND g.id = ANY($2::uuid[]) AND g.business_date <= $3::date)
           OR EXISTS (SELECT 1 FROM supplier_returns s
                       WHERE s.tenant_id = $1::uuid AND s.id = ANY($2::uuid[]) AND s.business_date <= $3::date) AS found`,
      [tenantId, documentIds, day],
    );
    return r.rows[0]?.found === true;
  },
};

@Global()
@Module({
  providers: [{ provide: INVENTORY_PURCHASE_DATES, useValue: inventoryPurchaseDates }],
  exports: [INVENTORY_PURCHASE_DATES],
})
export class InventoryPurchaseDatesModule {}
