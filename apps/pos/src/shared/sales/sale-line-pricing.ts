/**
 * RTV-20 B5 (spec 043 §9.1) — what a line sold from the price list was priced from and when, frozen with
 * the line. A line priced from the catalogue has none.
 */
export interface SaleLinePricing {
  readonly sourceScope: string;
  readonly priceEventId: string;
  readonly priceKind: string;
  readonly pricingRevision: number;
  readonly timeBasisEpoch: number;
  readonly pricedAtMs: number;
  readonly pricedAtUpperMs: number;
  readonly stale: boolean;
  readonly clockState: 'anchored' | 'unverified' | 'suspect';
  readonly untrustedEpisode: number | null;
}

/** The till's offline pricing setting and its last good price check, frozen when a sale is finalized. */
export interface SalePricingContext {
  readonly offlineMode: 'allow_cached' | 'deny_if_stale' | 'online_only';
  /** Trusted time; null when the till never had a good check. */
  readonly lastCheckMs: number | null;
}
