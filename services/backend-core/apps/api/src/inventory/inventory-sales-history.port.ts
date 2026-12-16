/**
 * RT-1840 — what the reorder suggestions (`inventory/reorder-suggestions.yaml`) need from sales: the net units sold per
 * store × product × sold unit over a window of store-local business dates, as an INVERTED port.
 *
 * Sales already imports inventory (sale capture writes the line findings and the stock effects), so inventory may not
 * import the sales port directly (RT-1454 import cycle), and naming a sales table in inventory SQL would grow the
 * module-boundaries baseline. Inventory declares the interface and DI token here; sales implements it
 * (`sales/inventory-sales-history.module.ts`, a `@Global()` module that only `app.module.ts` imports), so the SQL stays in
 * the module that owns the tables. Same pattern as `INVENTORY_STORE_DIRECTORY` (RT-1597).
 */
import type { PoolClient } from 'pg';

/** One store's window: business dates `from` to `to`, both included (`YYYY-MM-DD`). */
export interface StoreDateWindow {
  readonly storeId: string;
  readonly from: string;
  readonly to: string;
}

/**
 * The sold and returned quantities of one store × product × sold unit in the store's window. Quantities are exact
 * decimal strings (the lines' `numeric(19,6)` sums); line counts are whole numbers.
 */
export interface WindowUnitsSoldRow {
  readonly storeId: string;
  readonly productId: string;
  /** The unit the lines were sold in (`sale_lines.unit`), never converted. */
  readonly unit: string;
  /** Sum of the quantities of the lines of the store's sales with a business date in the window, voided sales excluded. */
  readonly soldQuantity: string;
  readonly soldLines: number;
  /**
   * Sum of the quantities of the return lines of the store's returns with a business date in the window, for lines of
   * this product and unit, returns of a voided sale excluded.
   */
  readonly returnedQuantity: string;
  readonly returnedLines: number;
}

export interface InventorySalesHistory {
  /**
   * Every store × product × unit with at least one sale line or return line in its store's window (ad-hoc lines, with no
   * product, are not read). A store absent from `windows` reads nothing. Runs on the caller's client (tenant RLS).
   */
  unitsSoldInWindows(
    client: PoolClient,
    tenantId: string,
    windows: readonly StoreDateWindow[],
  ): Promise<readonly WindowUnitsSoldRow[]>;
}

export const INVENTORY_SALES_HISTORY = Symbol('INVENTORY_SALES_HISTORY');
