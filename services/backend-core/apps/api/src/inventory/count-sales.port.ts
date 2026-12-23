/**
 * RTV-37 — what a Count Session needs from sales to tell whether a sale happened before or after a count, as an INVERTED
 * port (sales already imports inventory; see `count-open-quarantine.port.ts`).
 */
import type { PoolClient } from 'pg';

/** When one sale happened, as far as Backend-Core can know. */
export interface CountSaleFacts {
  readonly saleId: string;
  /** SERVER clock: when Backend-Core received the sale. */
  readonly receivedAt: Date;
  /** TILL clock: the sale's `occurredAt`, which ERPNext posts it at. */
  readonly occurredAt: Date;
  /**
   * TILL clock: the earlier of the payment and `occurredAt`. After a power cut a till finishes a paid sale at its next
   * start, so `occurredAt` can be much later than the goods left. Null when the sale carries no payment time.
   */
  readonly paidAt: Date | null;
  readonly deviceId: string | null;
}

export interface InventoryCountSales {
  /** The facts of the given sales. Runs on the caller's client (tenant RLS). */
  saleFacts(client: PoolClient, tenantId: string, saleIds: readonly string[]): Promise<readonly CountSaleFacts[]>;
  /**
   * Which of the products are on a captured sale of the store that has written no stock movement yet: the worker has not
   * processed it, or its tracking is unresolved.
   */
  productsOnUnappliedSales(
    client: PoolClient,
    tenantId: string,
    storeId: string,
    productIds: readonly string[],
  ): Promise<readonly string[]>;
}

export const INVENTORY_COUNT_SALES = Symbol('INVENTORY_COUNT_SALES');
