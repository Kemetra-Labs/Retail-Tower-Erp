/**
 * RT-1463 — what sales asks of the ERP posting side, as an INVERTED port (owner decision, RT-1463 comment 18345).
 *
 * The ERP posting side imports sales (its read port, `posting-reads.ts`), so sales may not import it back (the
 * RT-1454 cycle ratchet). Sales declares what it needs here instead; the ERP side implements it
 * (`erpnext-posting/sale-erp.adapter.ts`) and provides the token from a root `@Global()` module that only
 * `app.module.ts` imports (`erpnext-posting/sale-erp-port.module.ts`), as `STORE_PRICING_LIFECYCLE` and
 * `TRANSFER_ERP_PORT` do. Every method takes the caller's client, so the caller's transaction and tenant context (RLS)
 * stay in force, and each is a keyed lookup (0..1 per key) the caller merges after its own read.
 */
import type { PoolClient } from "pg";

/** The DI token the ERP posting side provides `SaleErpPort` under. */
export const SALE_ERP_PORT = "SALE_ERP_PORT";

/**
 * The ERP posting state of one originating row: its status, the ERPNext document reference, and whether it is closed as
 * history from before the books started (RTV-92), which is not a failure.
 */
export interface SalePostingState {
  readonly status: string;
  readonly documentRef: string | null;
  readonly closed: boolean;
}

export interface SaleErpPort {
  /**
   * sourceRefId -> the posting row of that kind that originated from it, in the tenant (the posting row is unique per
   * `(tenant_id, source_ref_id)`). A source with no posting row is absent. `sale_post` rows originate from a sale,
   * `reversal` rows from its void, refund or return.
   */
  postingStatesBySource(
    client: PoolClient,
    tenantId: string,
    kind: "sale_post" | "reversal",
    sourceRefIds: readonly string[],
  ): Promise<Map<string, SalePostingState>>;
  /** The tracking identities of the tenant (of those named) that have an ERPNext edge-map row (any kind). */
  identitiesWithEdgeMap(client: PoolClient, tenantId: string, identityIds: readonly string[]): Promise<Set<string>>;
}
