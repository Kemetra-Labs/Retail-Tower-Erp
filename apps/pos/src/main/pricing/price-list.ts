/**
 * RTV-20 B4 — the price of a product at a scan, from the price list the till holds (spec 043 §6.3, §7).
 *
 * It applies only while the catalogue the till HOLDS is under `pricing` (`authority-switch.ts`): never by
 * what the manifest wants, and never by what this build can do. Then the list is the only source of a
 * price. Whatever is missing (the list, a trusted time, a price in effect, a build that keeps the list
 * current) means "not for sale", never the catalogue's price.
 *
 * Nothing here is cached. Take a reading and use it without waiting in between: a list read before an
 * `await` may have been replaced after it.
 */
import type { PricingNotice, PricingStatus } from '../../shared/catalogue/pricing-status.js';
import type { DatabaseHandle } from '../db/client.js';
import { DEFAULT_CURRENCY_CODE } from '../sales-sync/create-sale-sync-client.js';
import type { ClockSnapshot, ClockState, TrustedClock } from '../trusted-clock/trusted-clock.js';
import { OF_THIS_PAIRING } from './authority-switch.js';
import type { PriceChecks } from './price-checks.js';
import type { Statement } from './projection-store.js';
import { DEFAULT_FRESHNESS, minorUnitsOf, type PricingFreshness } from './wire.js';

export type PricingAuthority = 'legacy' | 'pricing';

/** What a line sold from the price list keeps for good (spec 043 §9.1). */
export interface LinePricing {
  readonly sourceScope: string;
  readonly priceEventId: string;
  readonly priceKind: string;
  readonly pricingRevision: number;
  readonly timeBasisEpoch: number;
  readonly pricedAtMs: number;
  readonly pricedAtUpperMs: number;
  readonly stale: boolean;
  readonly clockState: ClockState;
  readonly untrustedEpisode: number | null;
}

export interface ListPrice {
  readonly unitPriceMinor: number;
  readonly pricing: LinePricing;
}

/** One look at the list and the clock, for all the products of one scan, search or cart. */
export interface PriceReading {
  /** False when no price can be told at all: no list, no trusted time, or a build that has no stream. */
  readonly usable: boolean;
  /** The price in effect now, or null: this product is not for sale. */
  priceOf(productId: string): ListPrice | null;
}

interface PriceListDeps {
  readonly db: DatabaseHandle;
  readonly clock: Pick<TrustedClock, 'read' | 'refused' | 'elapsedSince'>;
  /** `PRICING_STREAM_READY`: whether this build keeps the list current. */
  readonly ready: boolean;
  readonly checks: Pick<PriceChecks, 'now' | 'soon'>;
}

interface StateRow {
  readonly active_generation: number;
  readonly applied_epoch: number;
  readonly offline_mode: PricingFreshness['offlineMode'] | null;
  readonly max_staleness_seconds: number | null;
  readonly warn_after_seconds: number | null;
  readonly online_window_seconds: number | null;
  readonly last_check_ms: number | null;
}

/** What the till holds, usable or not. The epoch comes with the revision, the code with the failure. */
type HeldRow = Pick<StateRow, 'offline_mode' | 'applied_epoch' | 'last_check_ms'> & {
  readonly applied_revision: number | null;
  readonly failed_revision: number | null;
  readonly failure_code: string;
};

interface SegmentRow {
  readonly to_at: string | null;
  readonly amount: string;
  readonly currency_code: string;
  readonly tax_price_basis: string;
  readonly source_scope: string;
  readonly price_event_id: string;
  readonly price_kind: string;
  readonly pricing_revision: number;
}

/** The list, the clock and the age of the list at one instant. */
interface Look {
  readonly state: StateRow;
  readonly clock: ClockSnapshot;
  readonly nowMs: number;
  /** The latest it can be now. Anchored time is server time, so a fast wall clock does not count. */
  readonly upperMs: number;
  /** Since the last good check; Infinity when there is none, or when it lies in the future. */
  readonly ageMs: number;
  readonly stale: boolean;
}

const SELECT_AUTHORITY = 'SELECT pricing_authority FROM catalogue_sync_state WHERE tenant_id = ?';
const SELECT_STATE = `SELECT s.active_generation, s.applied_epoch, s.offline_mode,
    s.max_staleness_seconds, s.warn_after_seconds, s.online_window_seconds, s.last_check_ms
  FROM ${OF_THIS_PAIRING}
  WHERE s.id = 1 AND s.tenant_id = ? AND s.applied_revision IS NOT NULL`;
const SELECT_HELD = `SELECT s.offline_mode, s.last_check_ms, s.applied_revision, s.applied_epoch, s.failed_revision, s.failure_code
  FROM ${OF_THIS_PAIRING}
  WHERE s.id = 1 AND s.tenant_id = ?`;
/** Instants have one fixed-width form, so text order is time order. Segments never overlap. */
const SELECT_SEGMENT = `SELECT to_at, amount, currency_code, tax_price_basis, source_scope,
    price_event_id, price_kind, pricing_revision
  FROM pricing_segments
  WHERE generation = ? AND tenant_id = ? AND product_id = ? AND sell_unit = 'each' AND from_at <= ?
  ORDER BY from_at DESC LIMIT 1`;

const NO_PRICES: PriceReading = { usable: false, priceOf: () => null };

/**
 * The amount the till charges, or null. The till sells in one currency and adds no tax to a price, so a
 * list in another currency, or one without tax, has no price it could charge.
 */
function chargeable(row: SegmentRow): number | null {
  if (row.currency_code !== DEFAULT_CURRENCY_CODE || row.tax_price_basis !== 'inclusive')
    return null;
  return minorUnitsOf(row.amount, row.currency_code);
}

export class PriceList {
  private waiting = 0;

  constructor(private readonly deps: PriceListDeps) {}

  /** The authority of the catalogue the till holds for this tenant. */
  authority(tenantId: string): PricingAuthority {
    const row = this.sql(SELECT_AUTHORITY).get(tenantId) as
      | { pricing_authority: PricingAuthority | null }
      | undefined;
    return row?.pricing_authority ?? 'legacy';
  }

  /** Under `pricing` only. */
  reading(tenantId: string): PriceReading {
    const look = this.look(tenantId);
    if (look === null) return NO_PRICES;
    const { state, clock, nowMs, upperMs, stale } = look;
    const at = new Date(nowMs).toISOString();
    return {
      usable: true,
      priceOf: (productId) => {
        const row = this.sql(SELECT_SEGMENT).get(
          state.active_generation,
          tenantId,
          productId,
          at,
        ) as SegmentRow | undefined;
        if (row === undefined || (row.to_at !== null && row.to_at <= at)) return null;
        const unitPriceMinor = chargeable(row);
        if (unitPriceMinor === null) return null;
        return {
          unitPriceMinor,
          pricing: {
            sourceScope: row.source_scope,
            priceEventId: row.price_event_id,
            priceKind: row.price_kind,
            pricingRevision: row.pricing_revision,
            timeBasisEpoch: state.applied_epoch,
            pricedAtMs: nowMs,
            pricedAtUpperMs: upperMs,
            stale,
            clockState: clock.state,
            untrustedEpisode: clock.untrustedEpisode,
          },
        };
      },
    };
  }

  /**
   * Whether the Store's offline setting lets this till add units now (spec 043 §7.3). May wait up to 5 s
   * for a check under `online_only`. Under `legacy` it is always true.
   */
  async admits(tenantId: string): Promise<boolean> {
    if (this.authority(tenantId) === 'legacy') return true;
    const look = this.look(tenantId);
    if (look === null) {
      this.deps.checks.soon();
      return false;
    }
    switch (look.state.offline_mode ?? DEFAULT_FRESHNESS.offlineMode) {
      case 'allow_cached':
        return true;
      case 'deny_if_stale':
        if (look.stale) this.deps.checks.soon();
        return !look.stale;
      case 'online_only': {
        if (isOnline(look)) return true;
        this.waiting += 1;
        try {
          await this.deps.checks.now();
        } finally {
          this.waiting -= 1;
        }
        const after = this.look(tenantId);
        return after !== null && isOnline(after);
      }
    }
  }

  /** Whether units the cashier asked for still wait in `admits`: the sale must not go on without them. */
  checking(): boolean {
    return this.waiting > 0;
  }

  private clockRepair(): PricingStatus['clock_repair'] {
    const refused = this.deps.ready ? this.deps.clock.refused() : null;
    if (refused === null) return null;
    const { lowerMs, upperMs } = this.deps.clock.read();
    return {
      till_at: new Date(lowerMs ?? upperMs).toISOString(),
      server_at: new Date(refused.serverMs + this.deps.clock.elapsedSince(refused)).toISOString(),
    };
  }

  /** How current the list is, for the cashier and the diagnostics; null under `legacy`. */
  status(tenantId: string): PricingStatus | null {
    if (this.authority(tenantId) === 'legacy') return null;
    const held = this.sql(SELECT_HELD).get(tenantId) as HeldRow | undefined;
    const look = this.look(tenantId);
    return {
      notice: noticeOf(look),
      last_check_at:
        look === null || look.ageMs === Infinity
          ? null
          : new Date(look.upperMs - look.ageMs).toISOString(),
      checked: held !== undefined && held.last_check_ms !== null,
      offline_mode: held?.offline_mode ?? DEFAULT_FRESHNESS.offlineMode,
      clock_state: look?.clock.state ?? this.deps.clock.read().state,
      clock_repair: this.clockRepair(),
      applied:
        held === undefined || held.applied_revision === null
          ? null
          : { revision: held.applied_revision, epoch: held.applied_epoch },
      failure:
        held === undefined || held.failed_revision === null
          ? null
          : { revision: held.failed_revision, code: held.failure_code },
    };
  }

  private look(tenantId: string): Look | null {
    if (!this.deps.ready) return null;
    const state = this.sql(SELECT_STATE).get(tenantId) as StateRow | undefined;
    if (state === undefined) return null;
    const clock = this.deps.clock.read();
    const nowMs = clock.lowerMs;
    if (nowMs === null) return null;
    const upperMs = clock.state === 'anchored' ? nowMs : clock.upperMs;
    const checkedMs = state.last_check_ms;
    const ageMs = checkedMs === null || checkedMs > upperMs ? Infinity : upperMs - checkedMs;
    const maxS = state.max_staleness_seconds ?? DEFAULT_FRESHNESS.maxStalenessSeconds;
    const stale = clock.state === 'suspect' || ageMs > maxS * 1_000;
    return { state, clock, nowMs, upperMs, ageMs, stale };
  }

  private sql(text: string): Statement {
    return this.deps.db.prepare(text) as Statement;
  }
}

/** What a consumer of prices needs. */
export type Prices = Pick<PriceList, 'authority' | 'reading' | 'admits' | 'checking'>;

function noticeOf(look: Look | null): PricingNotice | null {
  if (look === null) return 'blocked';
  const { state, stale, ageMs, clock } = look;
  const mode = state.offline_mode ?? DEFAULT_FRESHNESS.offlineMode;
  if (mode === 'online_only' && !isOnline(look)) return 'blocked';
  if (stale) return mode === 'deny_if_stale' ? 'blocked' : 'stale';
  if (clock.state !== 'anchored') return 'paused';
  const warnS = state.warn_after_seconds ?? DEFAULT_FRESHNESS.warnAfterSeconds;
  return ageMs > warnS * 1_000 ? 'ageing' : null;
}

/** Outside `anchored` trusted time stands still, so only a new check can prove the till is online. */
function isOnline({ clock, ageMs, state }: Look): boolean {
  const windowS = state.online_window_seconds ?? DEFAULT_FRESHNESS.onlineWindowSeconds;
  return clock.state === 'anchored' && ageMs <= windowS * 1_000;
}
