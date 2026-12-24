/**
 * RTV-20 B4 — cart lines under the price list (spec 043 §6.3, §7.3, §8.2).
 *
 * A line keeps the price it was added at, with what that price came from (`cart_line_pricing`, migration
 * 0082). Units join a line only while the price in effect is still that line's own price; a sale cannot
 * be tendered while a line's product has no price in effect any more.
 *
 * Under `legacy` nothing here changes a cart.
 */
import type { CartRefusalReason } from '../../shared/cart/refusal.js';
import type { DatabaseHandle } from '../db/client.js';
import type { LinePricing, ListPrice, Prices } from '../pricing/price-list.js';
import type { ClockState } from '../trusted-clock/trusted-clock.js';
import type { CartLineRow } from './cart-store.js';

type Line = Pick<CartLineRow, 'line_id' | 'item_ref' | 'unit_price_minor'>;

interface PricingRow {
  readonly source_scope: string;
  readonly price_event_id: string;
  readonly price_kind: string;
  readonly pricing_revision: number;
  readonly time_basis_epoch: number;
  readonly priced_at_ms: number;
  readonly priced_at_upper_ms: number;
  readonly stale: number;
  readonly clock_state: ClockState;
  readonly untrusted_episode: number | null;
}

interface Statement {
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): unknown;
}

const PUT = `INSERT OR REPLACE INTO cart_line_pricing (line_id, source_scope, price_event_id, price_kind,
    pricing_revision, time_basis_epoch, priced_at_ms, priced_at_upper_ms, stale, clock_state,
    untrusted_episode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const CLOCK_RANK: Readonly<Record<ClockState, number>> = { anchored: 0, unverified: 1, suspect: 2 };

/**
 * One record for a line whose units were added at different moments, all at the same price. It must not
 * look better than any of them: the newest moment, unless an earlier one had a less trusted clock.
 */
export function joinLinePricing(before: LinePricing, added: LinePricing): LinePricing {
  const worse = CLOCK_RANK[before.clockState] > CLOCK_RANK[added.clockState];
  return { ...(worse ? before : added), stale: before.stale || added.stale };
}

export class CartPricing {
  constructor(
    private readonly db: DatabaseHandle,
    private readonly prices: Prices,
  ) {}

  /** What the line was priced from; null for a line priced from the catalogue. */
  pricingOf(lineId: string): LinePricing | null {
    const row = this.sql('SELECT * FROM cart_line_pricing WHERE line_id = ?').get(lineId) as
      | PricingRow
      | undefined;
    if (row === undefined) return null;
    return {
      sourceScope: row.source_scope,
      priceEventId: row.price_event_id,
      priceKind: row.price_kind,
      pricingRevision: row.pricing_revision,
      timeBasisEpoch: row.time_basis_epoch,
      pricedAtMs: row.priced_at_ms,
      pricedAtUpperMs: row.priced_at_upper_ms,
      stale: row.stale === 1,
      clockState: row.clock_state,
      untrustedEpisode: row.untrusted_episode,
    };
  }

  /** Call inside the transaction that writes the line. Null: the line is now priced from the catalogue. */
  record(lineId: string, p: LinePricing | null): void {
    if (p === null) {
      this.sql('DELETE FROM cart_line_pricing WHERE line_id = ?').run(lineId);
      return;
    }
    this.sql(PUT).run(
      lineId,
      p.sourceScope,
      p.priceEventId,
      p.priceKind,
      p.pricingRevision,
      p.timeBasisEpoch,
      p.pricedAtMs,
      p.pricedAtUpperMs,
      p.stale ? 1 : 0,
      p.clockState,
      p.untrustedEpisode,
    );
  }

  /** The line a new unit joins: one that already has its price, from the same source. */
  lineToJoin<T extends Line>(lines: readonly T[], itemRef: string, unit: UnitPrice): T | undefined {
    return lines.find((line) => line.item_ref === itemRef && this.isPriceOf(line, unit));
  }

  /**
   * Whether the line keeps its own price (`raise`), next to another line of the same item at another price.
   */
  isPriceListLine(tenantId: string, line: Line): boolean {
    return this.prices.authority(tenantId) === 'pricing' || this.pricingOf(line.line_id) !== null;
  }

  /** Whether the Store's offline setting lets units be added now. May wait up to 5 s. */
  admits(tenantId: string): Promise<boolean> {
    return this.prices.admits(tenantId);
  }

  /** The line's record after more units at its own price, or why they cannot join it. */
  raise(tenantId: string, line: Line): LinePricing | CartRefusalReason {
    const held = this.pricingOf(line.line_id);
    // A catalogue line under the price list, or the other way round: the price in effect is another one.
    if (held === null || this.prices.authority(tenantId) === 'legacy') return 'price_changed';
    const now = this.prices.reading(tenantId).priceOf(line.item_ref);
    if (now === null) return 'no_price';
    return this.isPriceOf(line, now) ? joinLinePricing(held, now.pricing) : 'price_changed';
  }

  /** The lines whose product has no price in effect: they must be removed before tender. */
  unsellable(tenantId: string, lines: readonly Line[]): readonly string[] {
    if (this.prices.authority(tenantId) === 'legacy') return [];
    const reading = this.prices.reading(tenantId);
    // Without a trusted time no single line is at fault: `tenderRefusal` says so.
    if (!reading.usable) return [];
    return lines.filter((l) => reading.priceOf(l.item_ref) === null).map((l) => l.line_id);
  }

  /** Why this cart cannot be tendered. An old list does not count: its lines were priced already. */
  tenderRefusal(tenantId: string, lines: readonly Line[]): CartRefusalReason | null {
    if (this.prices.authority(tenantId) === 'legacy') return null;
    if (!this.prices.reading(tenantId).usable) return 'pricing_out_of_date';
    return this.unsellable(tenantId, lines).length > 0 ? 'line_unsellable' : null;
  }

  private isPriceOf(line: Line, unit: UnitPrice): boolean {
    const held = this.pricingOf(line.line_id);
    if (unit.pricing === undefined || held === null)
      return unit.pricing === undefined && held === null;
    return (
      line.unit_price_minor === unit.unitPriceMinor &&
      held.priceEventId === unit.pricing.priceEventId
    );
  }

  private sql(text: string): Statement {
    return this.db.prepare(text) as Statement;
  }
}

/** The price of one new unit; without `pricing` it comes from the catalogue. */
type UnitPrice = Pick<ListPrice, 'unitPriceMinor'> & { readonly pricing?: LinePricing };
