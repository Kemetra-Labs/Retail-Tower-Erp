/**
 * RTV-111: what the cash-up writes need to send a shift's drawer cash facts to ERPNext, declared by pos-shifts as an
 * INVERTED port.
 *
 * The posting rows, the tenant's switch and the books start date belong to `erp-sync`, which already reaches pos-shifts
 * through `sales`, so pos-shifts may not import it (RT-1454 cycle). `erp-sync/shift-drawer-postings.module.ts` answers
 * the port (a `@Global()` module that only `app.module.ts` imports), as `SHIFT_REFUND_SETTLEMENTS`.
 */
import type { PoolClient } from "pg";

/** A cash movement (its `movementId`), or the counted difference of a close (its `shiftId`). */
export interface DrawerCashFactRef {
  readonly fact: "movement" | "variance";
  readonly id: string;
}

export interface ShiftDrawerPostings {
  /** The first store-local day whose shifts post their drawer cash (`YYYY-MM-DD`); null while the tenant posts none. */
  postsFrom(client: PoolClient, tenantId: string): Promise<string | null>;
  /** The tenant's books start date, whatever its switch says now: no fact of a shift that posts is dated before it. */
  booksStart(client: PoolClient, tenantId: string): Promise<string | null>;
  /**
   * Writes the posting row of a fact recorded in this same transaction. The caller took the tenant's posting feed
   * sequence lock before any row lock. A failure must fail the fact: a shift that posts never records one unsent.
   */
  record(client: PoolClient, tenantId: string, ref: DrawerCashFactRef): Promise<void>;
}

export const SHIFT_DRAWER_POSTINGS = Symbol("SHIFT_DRAWER_POSTINGS");
