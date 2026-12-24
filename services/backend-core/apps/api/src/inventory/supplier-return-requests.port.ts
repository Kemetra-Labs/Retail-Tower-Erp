/**
 * RTV-46 — a return to a supplier that waits for a second person, as an INVERTED port. The request, its limit and its
 * approval belong to inventory; what the return is, whether it is still possible and how it is recorded belong to purchasing.
 *
 * `purchasing` imports inventory, so inventory may not import it nor name its tables in SQL. Same pattern as
 * `INVENTORY_PURCHASE_DATES`: `purchasing/supplier-return-requests.module.ts` provides it, a `@Global()` module that only
 * `app.module.ts` imports. Every function runs on the caller's client (tenant RLS), in its transaction.
 */
import type { PoolClient } from 'pg';

/** Why a return that waited can no longer be recorded. */
export type ReturnRefusal = 'supplier_inactive' | 'posting_off' | 'receipt_not_posted' | 'return_exceeds_received';

/** Contract `WriteOffRequestSupplierReturn`. */
export interface SupplierReturnDetails {
  readonly receiptId: string;
  readonly supplierId: string;
  readonly supplierName: string;
  /** The invoice that bills the receipt, or billed it when the return was recorded. */
  readonly invoiceId: string | null;
  readonly businessDate: string;
  readonly reason: string;
  /** The supplier already had the goods when the return was asked for. */
  readonly goodsLeft: boolean;
  readonly currencyCode: string;
  /** What the goods cost, which is what the supplier owes for them. */
  readonly totalCost: string;
  /** The supplier return, once it is recorded. */
  readonly returnId: string | null;
}

/** An approved return, checked under the locks of its receipt and invoice. */
export interface PreparedReturn {
  /** Null when it can be recorded. */
  readonly refusal: ReturnRefusal | null;
  /** Record it once: the document, the stock movements, the audit row and, with purchase posting on, its posting. */
  readonly write: () => Promise<void>;
}

export interface SupplierReturnRequests {
  /** The purchase posting locks, which come before every other lock, and whether posting is on until the transaction ends. */
  lockPosting(client: PoolClient, tenantId: string): Promise<boolean>;
  /** Lock the receipt and its invoice, and check the return again. */
  prepare(
    client: PoolClient,
    approval: {
      readonly tenantId: string;
      readonly requestId: string;
      readonly postingOn: boolean;
      readonly recordedBy: string;
      readonly approvedBy: string;
    },
  ): Promise<PreparedReturn>;
  /** By request id. */
  details(client: PoolClient, tenantId: string, requestIds: readonly string[]): Promise<ReadonlyMap<string, SupplierReturnDetails>>;
  /** Those of the waiting `requestIds` that can no longer be recorded. Takes no lock. */
  refused(client: PoolClient, tenantId: string, requestIds: readonly string[]): Promise<readonly string[]>;
}

export const SUPPLIER_RETURN_REQUESTS = Symbol('SUPPLIER_RETURN_REQUESTS');
