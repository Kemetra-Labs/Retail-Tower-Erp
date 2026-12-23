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

/** One product at one store, in the instants `(after, until]` (timestamps as text, exact to the microsecond). */
interface ProductStockEventQuery {
  readonly storeId: string;
  readonly productId: string;
  readonly after: string;
  readonly until: string | null;
}

/** One line of a sale, void or return that should have moved stock, keyed as its stock movement is. */
export interface ProductStockEvent {
  readonly eventType: 'sale' | 'sale_void' | 'sale_return';
  /** The sale, void or return (`stock_movements.event_ref_id`). */
  readonly eventRefId: string;
  readonly saleLineId: string;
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
    /** This product alone (RTV-54). Absent: every product. */
    productId?: string,
  ): Promise<readonly WindowUnitsSoldRow[]>;

  /**
   * RTV-54: whether anything of the product was sold, voided or returned at the store after `after` and, when `until` is
   * given, not later than it. A voided sale counts, as a sale and as a void. Instants, not business dates: a sale's own
   * time is the till's `occurred_at`; a void and a return carry the time the server recorded them.
   */
  hasStockEvents(client: PoolClient, tenantId: string, query: ProductStockEventQuery): Promise<boolean>;

  /** RTV-54: the same events, one entry per line. */
  stockEvents(client: PoolClient, tenantId: string, query: ProductStockEventQuery): Promise<readonly ProductStockEvent[]>;

  /** RTV-54: whether a refused or held sale of the store that names the product still waits in the sale quarantine. */
  hasOpenRefusedSale(client: PoolClient, tenantId: string, storeId: string, productId: string): Promise<boolean>;

  /**
   * RTV-54: whether a refused sale of the store that names the product and was made after `after` (or whose time is not
   * known) was written off. A write-off records no sale and moves no stock, although the goods may have left the shelf.
   */
  hasWrittenOffSale(client: PoolClient, tenantId: string, storeId: string, productId: string, after: string): Promise<boolean>;
}

export const INVENTORY_SALES_HISTORY = Symbol('INVENTORY_SALES_HISTORY');
