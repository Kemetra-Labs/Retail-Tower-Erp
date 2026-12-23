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

@Global()
@Module({
  providers: [{ provide: INVENTORY_PURCHASE_DATES, useValue: inventoryPurchaseDates }],
  exports: [INVENTORY_PURCHASE_DATES],
})
export class InventoryPurchaseDatesModule {}
