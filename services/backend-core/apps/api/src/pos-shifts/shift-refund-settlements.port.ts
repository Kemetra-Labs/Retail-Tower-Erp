/**
 * RT-1624 (RT-1545 F-3) — what the closeShift refund cross-check needs from the sales tables, declared by
 * pos-shifts as an INVERTED port.
 *
 * The returns, their tenders, the refund executions and the credit-sale reversals belong to `catalog`
 * (`tools/module-boundaries/module-map.json`), and catalog already imports pos-shifts, so pos-shifts may
 * not import the catalog port (RT-1454 cycle) and naming those tables in pos-shifts SQL would grow the
 * module-boundaries baseline. Pos-shifts declares the interface and DI token here; catalog answers it
 * (`catalog/sales/shift-refund-settlements.module.ts`, a `@Global()` module that only `app.module.ts`
 * imports). Same pattern as `INVENTORY_STORE_DIRECTORY` (RT-1597).
 */
import type { PoolClient } from "pg";

/** One claimed return as the refund cross-check needs it. Amounts are exact `numeric(19,4)` text. */
export interface RefundSettlementRow {
  readonly returnId: string;
  /** The return is a credit-sale return (a `sale_credit_reversals` row names it). */
  readonly creditSale: boolean;
  /** `sale_returns.return_total = 0`. */
  readonly zeroTotal: boolean;
  /** Its settled refund executions bound to THIS shift (`shift_ref`) reach its `return_total`. */
  readonly settledInShift: boolean;
  /** The sum of those settled executions' amounts (0 when none). */
  readonly settledAmount: string;
  /** The sum of its cash `sale_return_tenders` (the credit-sale contribution). */
  readonly cashTenderAmount: string;
}

/** The shift whose close is checked: its id is the executions' `shift_ref`. */
export interface SettlementShift {
  readonly shiftId: string;
  readonly tenantId: string;
  readonly storeId: string;
}

/**
 * One till sale as the void cash rules need it (RTV-101). Amounts are exact `numeric(19,4)` text.
 */
export interface VoidCashSaleRow {
  readonly saleId: string;
  /** The till's `externalId`, as captured. */
  readonly externalId: string;
  /** The terminal that made the sale; null when the capture did not record one. */
  readonly deviceId: string | null;
  readonly currencyCode: string;
  readonly posTotal: string;
  /** False when the till sent the sale without its tenders: the cash it took is unknown. */
  readonly tendersKnown: boolean;
  /** The sum of its cash tenders (0 when none, and when `tendersKnown` is false). */
  readonly cashTenderAmount: string;
  /** The sale's void (at most one); null when the server holds none. */
  readonly voidId: string | null;
}

export interface ShiftRefundSettlementReader {
  /**
   * The settlement of the given returns of `shift`'s tenant and store. Only executions with
   * `outcome = 'settled'` whose `shift_ref` is THIS shift count. Another tenant's or store's return,
   * and an unknown id, are absent. Runs on the caller's client (its transaction, lock and RLS).
   */
  readRefundSettlements(
    client: PoolClient,
    shift: SettlementShift,
    returnIds: ReadonlyArray<string>,
  ): Promise<RefundSettlementRow[]>;

  /**
   * RTV-101: the voided sales of `scope` whose void is one of `voidIds`. Another tenant's or store's
   * void, and an unknown id, are absent. Runs on the caller's client, as above.
   */
  readVoidedSales(
    client: PoolClient,
    scope: Pick<SettlementShift, "tenantId" | "storeId">,
    voidIds: ReadonlyArray<string>,
  ): Promise<VoidCashSaleRow[]>;

  /** RTV-101: the till sales of `scope` captured under `externalIds`, voided or not; an unknown id is absent. */
  readTillSales(
    client: PoolClient,
    scope: Pick<SettlementShift, "tenantId" | "storeId">,
    externalIds: ReadonlyArray<string>,
  ): Promise<VoidCashSaleRow[]>;
}

export const SHIFT_REFUND_SETTLEMENTS = Symbol("SHIFT_REFUND_SETTLEMENTS");
