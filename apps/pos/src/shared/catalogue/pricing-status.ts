/**
 * RTV-20 (spec 043 §4.2, §7.3) — `catalogue.pricingStatus`: how current the till's price list is. Read-only,
 * session-gated, and free of prices and secrets.
 */
import type { CatalogueRefusalReason } from './types.js';

/**
 * What the cashier must know, most serious first. `blocked`: no unit can be added now. `stale`: the prices
 * are old, but selling goes on. `paused`: the till cannot prove the time, so a scheduled price change does
 * not start. `ageing`: the last check was a while ago.
 */
export type PricingNotice = 'blocked' | 'stale' | 'paused' | 'ageing';

export interface PricingStatus {
  readonly notice: PricingNotice | null;
  /** The last good check of the list the till holds; null when there is none, or when it is not credible. */
  readonly last_check_at: string | null;
  /** Whether there was one, also when its time is not credible. */
  readonly checked: boolean;
  readonly offline_mode: 'allow_cached' | 'deny_if_stale' | 'online_only';
  readonly clock_state: 'anchored' | 'unverified' | 'suspect';
  /** Both times while the server's is refused as older than the till's: a manager can repair the clock. */
  readonly clock_repair: { readonly till_at: string; readonly server_at: string } | null;
  /** The list the till holds. */
  readonly applied: { readonly revision: number; readonly epoch: number } | null;
  /** The newest list the till could not take, until it takes one. */
  readonly failure: { readonly revision: number; readonly code: string } | null;
}

export type CataloguePricingStatusResponse =
  /** `status` is null while the Store's prices still come from the catalogue. */
  | { kind: 'ok'; status: PricingStatus | null }
  | { kind: 'refused'; reason: CatalogueRefusalReason };

/**
 * `catalogue.repairPriceClock`. `not_needed`: the till's time agrees with the server again. `not_confirmed`:
 * no fresh answer from the server. `server_doubtful`: the device's own clock agrees with the till's time and
 * not with the server's. Nothing is changed by any refusal.
 */
export type CatalogueRepairPriceClockResponse =
  | { kind: 'ok' }
  | {
      kind: 'refused';
      reason: 'not_allowed' | 'not_needed' | 'not_confirmed' | 'server_doubtful' | 'failed';
    };
