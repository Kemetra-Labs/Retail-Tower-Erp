/**
 * RTV-54 — what a stock figure needs from the ERPNext stock import, as an INVERTED port: whether a stock row of the product
 * was read from ERPNext but wrote no movement here, and on which day the imported ones were posted.
 *
 * `erp-sync` imports inventory, so inventory may not import it (RT-1454 import cycle) nor name its tables in SQL. Same
 * pattern as `INVENTORY_SALES_HISTORY`: `erp-sync/inventory-erp-stock-gaps.module.ts` provides it, a `@Global()` module that
 * only `app.module.ts` imports.
 */
import type { PoolClient } from 'pg';

/** Every method runs on the caller's client (tenant RLS). */
export interface InventoryErpStockGaps {
  /**
   * For each query, in order: whether ERPNext stock rows of the product at the store, created in ERPNext after `after` (an ISO instant), changed its
   * stock there and wrote no movement: refused by the import, or inside the store's opening snapshot. The rows of one
   * voucher that add up to zero (a receipt and its cancellation) changed nothing. A row recorded before its product was
   * looked up counts for the product its Item maps to now; a row whose Item maps to no product cannot be tied to one and is
   * not seen here.
   */
  hasUnrecordedRowSince(
    client: PoolClient,
    tenantId: string,
    queries: readonly { readonly storeId: string; readonly productId: string; readonly after: string }[],
  ): Promise<readonly boolean[]>;

  /**
   * For each query, in order: whether any of the imported rows `rowIds` (a movement's `event_ref_id`) was posted in ERPNext on or before `day`
   * (`YYYY-MM-DD`). A row imported before its posting date was kept has none; it might have been, so it counts.
   */
  anyPostedOnOrBefore(
    client: PoolClient,
    tenantId: string,
    queries: readonly { readonly rowIds: readonly string[]; readonly day: string }[],
  ): Promise<readonly boolean[]>;
}

export const INVENTORY_ERP_STOCK_GAPS = Symbol('INVENTORY_ERP_STOCK_GAPS');
