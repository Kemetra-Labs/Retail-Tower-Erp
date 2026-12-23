/**
 * RTV-54 — what the stock trust rule needs to know about stock changes made in ERPNext, as an INVERTED port:
 *   - a change the server received for the product but did not import, so no movement carries it;
 *   - whether a change it did import is dated on or before the day of a count: its movement carries the time it was keyed
 *     into ERPNext, so the ledger alone cannot tell that the goods were already on the shelf.
 *
 * erp-sync imports inventory, so inventory may not import erp-sync. Same pattern as `INVENTORY_PURCHASE_DATES`: erp-sync
 * implements it (`erp-sync/erpnext-stock-import/inventory-erp-stock-changes.module.ts`, a `@Global()` module that only
 * `app.module.ts` imports).
 */
import type { PoolClient } from 'pg';

export interface InventoryErpStockChanges {
  /** Whether a change of the product at the store, made in ERPNext after `after`, was received but not imported. */
  hasUnimported(client: PoolClient, tenantId: string, storeId: string, productId: string, after: string): Promise<boolean>;
  /** Whether any of the imported rows (a movement's `event_ref_id`) has an ERPNext posting date on or before `day`, or none. */
  anyDatedOnOrBefore(client: PoolClient, tenantId: string, importRowIds: readonly string[], day: string): Promise<boolean>;
}

export const INVENTORY_ERP_STOCK_CHANGES = Symbol('INVENTORY_ERP_STOCK_CHANGES');
