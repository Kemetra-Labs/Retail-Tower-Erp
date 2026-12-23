/**
 * RTV-54 — what a stock figure needs from the ERPNext stock import: whether a stock row of the product was read from
 * ERPNext but could not be recorded, as an INVERTED port.
 *
 * `erp-sync` imports inventory, so inventory may not import it (RT-1454 import cycle) nor name its tables in SQL. Same
 * pattern as `INVENTORY_SALES_HISTORY`: `erp-sync/inventory-erp-stock-gaps.module.ts` provides it, a `@Global()` module that
 * only `app.module.ts` imports.
 */
import type { PoolClient } from 'pg';

export interface InventoryErpStockGaps {
  /**
   * Whether an ERPNext stock row of the product at the store, created in ERPNext after `after` (an ISO instant), was
   * refused by the import (its unit, precision or key). A row whose Item maps to no product cannot be tied to one and is
   * not seen here. Runs on the caller's client (tenant RLS).
   */
  hasRefusedRowSince(
    client: PoolClient,
    tenantId: string,
    query: { readonly storeId: string; readonly productId: string; readonly after: string },
  ): Promise<boolean>;
}

export const INVENTORY_ERP_STOCK_GAPS = Symbol('INVENTORY_ERP_STOCK_GAPS');
