/**
 * Pricing bundle B (spec 044 §6.1) — what the sell path needs from Pricing, declared by Catalog
 * (an inverted port, the RT-1525 pattern): Pricing already imports the catalog port, so Catalog
 * may not import Pricing — that closes a module cycle (RT-1454). Catalog declares this interface
 * and its DI token instead; Pricing implements it (`pricing/pricing-sell-path.adapter.ts`) and
 * provides the token from a root `@Global()` module (`pricing/pricing-sell-path.module.ts`) that
 * only the composition root (`app.module.ts`) imports. The methods take the caller's `PoolClient`,
 * so the authority read and the price resolution run in the caller's transaction under its RLS
 * context, in the same snapshot as the catalogue rows they price.
 *
 * The contract: the tenant's `tenant_pricing_authority` row decides what POS sells from.
 * `legacy` and `cutover_in_progress` serve the legacy Tenant ⊕ Store Override COALESCE unchanged
 * (served authority `legacy`); `pricing` serves the Pricing resolver's price and never falls back
 * to the legacy columns. A missing or unknown authority row is corruption: {@link
 * SellPathPricingPort.readState} throws {@link PricingAuthorityMissingError} (a 500), never
 * silently legacy.
 */
import type { PoolClient } from "pg";

/** The DI token Pricing provides {@link SellPathPricingPort} under. */
export const SELL_PATH_PRICING_PORT = "SELL_PATH_PRICING_PORT";

/** The authority the sell path serves: `cutover_in_progress` is served as `legacy`. */
export type ServedPricingAuthority = "legacy" | "pricing";

/**
 * The tenant's sell-path pricing state at one instant: the served authority, and under `pricing`
 * the head Pricing Revision the prices resolve at plus the next future instant at which a
 * published price for the store can change without a publish (an event or Zone-membership
 * boundary), or null when none is published or the caller did not ask for it, and the store's
 * live time zone the `store_local` bounds resolve in (null when the store is not live: every price
 * is then null, fail closed). The read-down cursor carries this state so a flip, a publish, a passed
 * boundary or a store time-zone change forces the till to re-baseline (`snapshot_required`) instead
 * of selling from a stale replica. Under `legacy` all three are null: legacy changes travel the
 * catalogue change log as before.
 *
 * `flipSequence` is set under either authority: the authority row's `authority_flip_sequence`
 * (decimal string), new at every cutover and rollback, null before the first. It tells apart two
 * periods under the same authority (spec 044 §7.3).
 */
export interface SellPathPricingState {
  readonly servedAuthority: ServedPricingAuthority;
  readonly headRevision: number | null;
  readonly nextBoundaryMs: number | null;
  readonly storeTimezone: string | null;
  readonly flipSequence: string | null;
}

/** What {@link SellPathPricingPort.readState} computes beyond the authority, revision and zone. */
export interface ReadStateOptions {
  /**
   * Also compute `nextBoundaryMs` (a scan of every visible event that can price the store). Only
   * the read-down needs it, for its cursor; every other caller leaves it off and gets null.
   */
  readonly withBoundary?: boolean;
}

/** One product's Pricing price: exact decimal at `numeric(19,4)` scale, in the Book's currency. */
export interface SellPathPrice {
  readonly price: string;
  readonly currencyCode: string;
}

/**
 * The tenant has no `tenant_pricing_authority` row, or its value is outside the known states.
 * The row always exists (0132 seeds it and a tenants trigger inserts it), so this is corruption
 * and every sell-path read fails closed with it (a 500 `system_failure`), never legacy prices.
 */
export class PricingAuthorityMissingError extends Error {
  constructor() {
    super("pricing authority missing");
    this.name = "PricingAuthorityMissingError";
  }
}

/**
 * RTV-19 (spec 044 §5.1, PR-11 shadow): one row the read-down served under `legacy`, as legacy
 * priced it before the sellable filter (the Tenant ⊕ Store Override COALESCE; null when unpriced).
 */
export interface ShadowRow {
  readonly productId: string;
  readonly price: string | null;
  readonly currencyCode: string | null;
}

/** The spec 044 §5.3 class of one shadow-compared pair (`equal` when legacy and Pricing agree). */
export type ShadowPairClass = "equal" | "reason_only" | "import_lag" | "blocked_exception" | "unexplained";

/** Pairs compared by one shadow call, counted by class. */
export type ShadowTally = Readonly<Record<ShadowPairClass, number>>;

export interface SellPathPricingPort {
  /**
   * The tenant's {@link SellPathPricingState} for `storeId` at `instant`, read on the caller's
   * client. Throws {@link PricingAuthorityMissingError} on a missing/unknown authority row.
   * `nextBoundaryMs` is computed only with `options.withBoundary`.
   */
  readState(
    client: Pick<PoolClient, "query">,
    tenantId: string,
    storeId: string,
    instant: Date,
    options?: ReadStateOptions,
  ): Promise<SellPathPricingState>;

  /**
   * The Pricing price of each of `productIds` at the store and `instant`, resolved at the state's
   * head revision in the state's store time zone (sell unit `each`, Store > Zone > Book), so a
   * snapshot that pins its state prices every page identically. Only called under `pricing`. A product
   * without a price at the instant maps to null and one a data defect keeps from being priced (a resolver
   * error, an unrepresentable price, no Book, revision or store zone) to `error`: neither has a price (fail closed, no legacy fallback). Every requested id is present
   * in the map.
   */
  resolvePrices(
    client: Pick<PoolClient, "query">,
    input: {
      readonly tenantId: string;
      readonly storeId: string;
      readonly productIds: readonly string[];
      readonly state: SellPathPricingState;
      readonly instant: Date;
    },
  ): Promise<ReadonlyMap<string, SellPathPrice | "error" | null>>;

  /**
   * RTV-19 (spec 044 §5.1–§5.3, PR-11 shadow). For a tenant on `legacy` that has been imported,
   * resolve each row's product with the spec 041 resolver at (`instant`, head revision) in the
   * store's live zone and classify it against the legacy price the read-down served, exactly as
   * the equivalence sweep does. An equal priced pair whose pricing projection, what a till would
   * receive, does not carry the same price is `unexplained` (§5.2). The result is never served. Null when there is nothing to compare:
   * the tenant has no import run, or the store has no live time zone. Read-only, on the caller's
   * client; the caller isolates it (a savepoint) so a failure here never fails the read.
   */
  shadowCompare(
    client: Pick<PoolClient, "query">,
    input: {
      readonly tenantId: string;
      readonly storeId: string;
      readonly rows: readonly ShadowRow[];
      readonly instant: Date;
    },
  ): Promise<ShadowTally | null>;
}
