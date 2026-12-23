/**
 * RTV-54 — provides inventory's inverted port `INVENTORY_PURCHASE_DATES` (the business dates of purchase documents).
 * `@Global()` and imported ONCE, by the composition root (`app.module.ts`): inventory may not import purchasing
 * (purchasing imports inventory), so the SQL stays in the module that owns the tables.
 */
import { Global, Module } from '@nestjs/common';

import { INVENTORY_PURCHASE_DATES, type InventoryPurchaseDates } from '../inventory';

const DATED_SQL = `
  SELECT EXISTS (SELECT 1 FROM goods_receipts r
                  WHERE r.tenant_id = $1::uuid AND r.id = ANY($2::uuid[]) AND r.business_date <= $3::date)
      OR EXISTS (SELECT 1 FROM supplier_returns s
                  WHERE s.tenant_id = $1::uuid AND s.id = ANY($2::uuid[]) AND s.business_date <= $3::date) AS found`;

const inventoryPurchaseDates: InventoryPurchaseDates = {
  async anyDatedOnOrBefore(client, tenantId, documentIds, day) {
    if (documentIds.length === 0) return false;
    const r = await client.query<{ found: boolean }>(DATED_SQL, [tenantId, documentIds, day]);
    return r.rows[0]?.found === true;
  },
};

@Global()
@Module({
  providers: [{ provide: INVENTORY_PURCHASE_DATES, useValue: inventoryPurchaseDates }],
  exports: [INVENTORY_PURCHASE_DATES],
})
export class InventoryPurchaseDatesModule {}
