/**
 * RTV-33 — what the Count Cut barrier needs from sales: which tills uploaded a refused or held sale of the store that
 * still waits in the sale quarantine, as an INVERTED port.
 *
 * Sales already imports inventory, so inventory may not import sales (RT-1454 import cycle), and naming a sales table in
 * inventory SQL would grow the module-boundaries baseline. Same pattern as `INVENTORY_SALES_HISTORY`: sales implements it
 * (`sales/inventory-open-quarantine.module.ts`, a `@Global()` module that only `app.module.ts` imports).
 */
import type { PoolClient } from 'pg';

export interface InventoryOpenQuarantine {
  /**
   * The devices that uploaded at least one `open` item of the store, each once, ordered by id. A device may be revoked,
   * retired or expired by now: the item still belongs to the store. Runs on the caller's client (tenant RLS).
   */
  devicesWithOpenItems(client: PoolClient, tenantId: string, storeId: string): Promise<readonly string[]>;

  /**
   * RTV-54: for each query, in order, whether a refused or held sale of the store that never became a captured sale (`open`,
   * or written off) may hold the product and was made after `after` (an ISO instant) or has no time. A sale whose lines cannot be read
   * may hold any product; a line without a product reference holds none.
   */
  mayHoldProductSince(
    client: PoolClient,
    tenantId: string,
    queries: readonly { readonly storeId: string; readonly productId: string; readonly after: string }[],
  ): Promise<readonly boolean[]>;
}

export const INVENTORY_OPEN_QUARANTINE = Symbol('INVENTORY_OPEN_QUARANTINE');
