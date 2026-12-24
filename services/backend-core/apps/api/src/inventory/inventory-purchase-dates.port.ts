/**
 * RTV-54 — what a stock figure needs from purchasing, as an INVERTED port: the business dates of goods receipts and supplier
 * returns. Their movements carry the time they were entered, so the ledger alone cannot tell that the goods had moved before
 * a count.
 *
 * `purchasing` imports inventory, so inventory may not import it nor name its tables in SQL. Same pattern as
 * `INVENTORY_SALES_HISTORY`: `purchasing/inventory-purchase-dates.module.ts` provides it, a `@Global()` module that only
 * `app.module.ts` imports.
 */
import type { PoolClient } from 'pg';

export interface InventoryPurchaseDates {
  /**
   * For each query, in order: whether any of the goods receipts or supplier returns `documentIds` (a movement's `event_ref_id`) has a business date on
   * or before `day` (`YYYY-MM-DD`). Runs on the caller's client (tenant RLS).
   */
  anyDatedOnOrBefore(
    client: PoolClient,
    tenantId: string,
    queries: readonly { readonly documentIds: readonly string[]; readonly day: string }[],
  ): Promise<readonly boolean[]>;
}

export const INVENTORY_PURCHASE_DATES = Symbol('INVENTORY_PURCHASE_DATES');

/** RTV-86: goods a supplier has still to deliver on open purchase orders, one row per store × product × unit. */
interface OnOrderQuantity {
  readonly storeId: string;
  readonly productId: string;
  readonly stockingUnit: string;
  /** Decimal string: ordered minus received, over the open and partly received orders. */
  readonly quantity: string;
}

export interface InventoryOnOrder {
  /** Empty when the tenant's purchase orders are switched off. Runs on the caller's client (tenant RLS). */
  openOrderQuantities(client: PoolClient, tenantId: string, storeIds: readonly string[]): Promise<readonly OnOrderQuantity[]>;
}

export const INVENTORY_ON_ORDER = Symbol('INVENTORY_ON_ORDER');
