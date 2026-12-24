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

/** One product line of a captured sale. */
export interface CountSaleLine {
  readonly saleId: string;
  readonly saleLineId: string;
  readonly productId: string;
  /** The sale waits for a batch to be resolved, so none of its lines has a stock movement yet. */
  readonly unresolved: boolean;
  /** The row stands for a void or return of the line after `since`, not for the sale itself. */
  readonly reversed: boolean;
}

/** A line of a sale that was processed for good: if it has no stock movement now, it never gets one. */
export interface ProcessedSaleLine extends CountSaleLine {
  /** The quantity sold, exact decimal text at the scale of a stock quantity, rounded away from zero; in the sale's own unit. */
  readonly quantity: string;
  /** TILL clock: ERPNext posts the sale at this time. */
  readonly occurredAt: Date;
  readonly sourceSystem: string;
  readonly externalId: string;
  /** Voids and returns of the line, same text form and unit as `quantity`, rounded as `quantity` is, on the running total. */
  readonly takenBack: ReadonlyArray<{ readonly at: Date; readonly quantity: string }>;
}

export interface InventoryCountSales {
  /** The facts of the given sales. Runs on the caller's client (tenant RLS). */
  saleFacts(client: PoolClient, tenantId: string, saleIds: readonly string[]): Promise<readonly CountSaleFacts[]>;
  /**
   * The lines of the given products on every sale of the store that a count may be wrong about: received, dated or processed
   * after `since`, not processed yet, with an unresolved batch, or voided or returned after `since`. Inventory decides which of them have a
   * stock movement: a processed line can have none (sale effects off, a unit or precision that cannot be written), and
   * ERPNext still takes its quantity off.
   */
  saleLinesToAccountFor(
    client: PoolClient,
    tenantId: string,
    storeId: string,
    productIds: readonly string[],
    since: Date,
  ): Promise<readonly CountSaleLine[]>;
  /** RTV-43: the lines of the given products on processed sales, without a batch to resolve, received or processed after `learnedAfter`. */
  processedSaleLines(
    client: PoolClient,
    tenantId: string,
    storeId: string,
    productIds: readonly string[],
    period: { readonly learnedAfter: Date; readonly occurredUntil: Date },
  ): Promise<readonly ProcessedSaleLine[]>;
}

export const INVENTORY_COUNT_SALES = Symbol('INVENTORY_COUNT_SALES');
