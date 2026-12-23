/**
 * RTV-54 — what the stock trust rule needs from purchasing: whether goods whose paperwork was entered after a count were
 * dated on or before the day of that count, as an INVERTED port. A purchase movement carries the time it was entered, so
 * the ledger alone cannot tell that the goods were already on the shelf when it was counted.
 *
 * Purchasing imports inventory, so inventory may not import purchasing. Same pattern as `INVENTORY_SALES_HISTORY`:
 * purchasing implements it (`purchasing/inventory-purchase-dates.module.ts`, a `@Global()` module that only
 * `app.module.ts` imports).
 */
import type { PoolClient } from 'pg';

export interface InventoryPurchaseDates {
  /** Whether any of the goods receipts or supplier returns `documentIds` has a business date on or before `day`. */
  anyDatedOnOrBefore(client: PoolClient, tenantId: string, documentIds: readonly string[], day: string): Promise<boolean>;
}

export const INVENTORY_PURCHASE_DATES = Symbol('INVENTORY_PURCHASE_DATES');
