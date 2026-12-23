/**
 * RT-1840 — what the reorder suggestions (`inventory/reorder-suggestions.yaml`) need from sales: the net units sold per
 * store × product × sold unit over a window of store-local business dates, as an INVERTED port.
 *
 * Sales already imports inventory (sale capture writes the line findings and the stock effects), so inventory may not
 * import the sales port directly (RT-1454 import cycle), and naming a sales table in inventory SQL would grow the
 * module-boundaries baseline. Inventory declares the interface and DI token here; sales implements it
 * (`sales/inventory-sales-history.module.ts`, a `@Global()` module that only `app.module.ts` imports), so the SQL stays in
 * the module that owns the tables. Same pattern as `INVENTORY_STORE_DIRECTORY` (RT-1597).
 *
 * RTV-54 adds `saleLinesSince`: the sale lines a stock figure must account for since the product's last count.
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

/** Which lines `saleLinesSince` reads: one product at one store, after a count. Instants are ISO strings with microseconds. */
export interface SaleLinesSinceQuery {
  readonly storeId: string;
  readonly productId: string;
  /** When the server took the count into the figure: a sale it received later is after the count. */
  readonly learnedAfter: string;
  /** When the goods were counted, first and last position. `countedFrom` is never later than `learnedAfter`. */
  readonly countedFrom: string;
  readonly countedUntil: string;
  /** The last line of the previous page, null on the first one. */
  readonly afterLineId: string | null;
}

/** What happened to one sale line around a count. */
export interface SaleLineSince {
  readonly saleLineId: string;
  readonly saleId: string;
  /** The goods were sold (paid, when the till says so) after `countedFrom`. */
  readonly soldAfterFrom: boolean;
  /** The goods were sold after `countedUntil`: they were there to be counted. */
  readonly soldAfterUntil: boolean;
  /** The sale was made after `countedFrom`, or the server received it after `learnedAfter`. */
  readonly saleLearnedAfter: boolean;
  /** The sale's void, null when it has none. */
  readonly voidId: string | null;
  /** The void was received after `countedFrom`. */
  readonly voidedAfter: boolean;
  /** The returns of this line received after `countedFrom`. */
  readonly returnIds: readonly string[];
}

export interface InventorySalesHistory {
  /**
   * Every store × product × unit with at least one sale line or return line in its store's window (ad-hoc lines, with no
   * product, are not read). A store absent from `windows` reads nothing; `productId` limits the read to one product. Runs
   * on the caller's client (tenant RLS).
   */
  unitsSoldInWindows(
    client: PoolClient,
    tenantId: string,
    windows: readonly StoreDateWindow[],
    productId?: string,
  ): Promise<readonly WindowUnitsSoldRow[]>;

  /**
   * RTV-54: for each query, in order, one page by line id of at most `limit` of the product's sale lines (quantity not zero)
   * with a sale, void or return after the count. Facts only: whether each one reached stock is the caller's question. Runs on
   * the caller's client (tenant RLS).
   */
  saleLinesSince(
    client: PoolClient,
    tenantId: string,
    queries: readonly SaleLinesSinceQuery[],
    limit: number,
  ): Promise<readonly (readonly SaleLineSince[])[]>;
}

export const INVENTORY_SALES_HISTORY = Symbol('INVENTORY_SALES_HISTORY');
