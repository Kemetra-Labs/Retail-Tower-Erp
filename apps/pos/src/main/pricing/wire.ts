/**
 * RTV-20 B4 — reads the pricing stream's answers (`pricing/pos-pricing.yaml`) from untrusted JSON.
 *
 * Every field the till knows is checked; a field it does not know is ignored, because later contract
 * versions add optional ones. A value of the wrong shape makes the whole answer unreadable (null):
 * the till never applies part of a price list.
 */
import { createHash, type Hash } from 'node:crypto';
import { exponentFor } from '../sales-sync/create-sale-sync-client.js';
import { decimalStringToMinorUnits } from '../catalogue/read-down/map-sellable-row.js';

/** The pair that names one store price list. Both numbers only rise. */
export interface PricingPair {
  readonly revision: number;
  readonly epoch: number;
}

/** The offline pricing settings, already inside the till's bounds (spec 043 §7.2). */
export interface PricingFreshness {
  readonly offlineMode: 'allow_cached' | 'deny_if_stale' | 'online_only';
  readonly maxStalenessSeconds: number;
  readonly warnAfterSeconds: number;
  readonly onlineWindowSeconds: number;
  readonly pollIntervalSeconds: number;
  readonly policyRevisionId: string | null;
}

export interface PricingManifest {
  readonly authority: 'legacy' | 'pricing';
  readonly serverMs: number;
  readonly freshness: PricingFreshness;
  /** The Store's current price list; null when the Store has none. */
  readonly target: PricingTarget | null;
}

export interface PricingTarget {
  readonly pair: PricingPair;
  readonly contentHash: string;
  readonly entryCount: number;
}

export interface PricingSegment {
  readonly productId: string;
  readonly sellUnit: string;
  readonly from: string;
  readonly to: string | null;
  readonly amount: string;
  readonly currencyCode: string;
  readonly taxPriceBasis: string;
  readonly sourceScope: string;
  readonly priceEventId: string;
  readonly priceKind: string;
  readonly pricingRevision: number;
}

export interface PricingPage {
  readonly pair: PricingPair;
  readonly entryCount: number;
  readonly segments: readonly PricingSegment[];
  readonly nextPageToken: string | null;
  /** The whole list's totals, on the last page only. */
  readonly total: { readonly contentHash: string; readonly entryCount: number } | null;
}

/** Spec 043 §7.2: also what a till uses while the manifest carries no settings. */
export const DEFAULT_FRESHNESS: PricingFreshness = {
  offlineMode: 'allow_cached',
  maxStalenessSeconds: 86_400,
  warnAfterSeconds: 43_200,
  onlineWindowSeconds: 360,
  pollIntervalSeconds: 300,
  policyRevisionId: null,
};
const MAX_STALENESS_CEILING_S = 259_200;
const POLL_MIN_S = 60;
const POLL_MAX_S = 3_600;
const ONLINE_WINDOW_MARGIN_S = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const AMOUNT = /^\d{1,15}(\.\d{1,4})?$/;
const CURRENCY = /^[A-Z]{3}$/;
const CONTENT_HASH = /^sha256:[0-9a-f]{64}$/;
const PAGE_TOKEN = /^.{1,512}$/s;
const POLICY_REVISION = /^.{1,64}$/s;

type Fields = Readonly<Record<string, unknown>>;

function fieldsOf(value: unknown): Fields | null {
  return typeof value === 'object' && value !== null ? (value as Fields) : null;
}

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
const isPositive = (value: unknown): value is number => isCount(value) && value > 0;
const matches = (value: unknown, pattern: RegExp): value is string =>
  typeof value === 'string' && pattern.test(value);
const isOneOf = <T extends string>(value: unknown, allowed: readonly T[]): value is T =>
  (allowed as readonly unknown[]).includes(value);

/** An instant in the one form of the projection, naming a day and hour that exist. */
function isInstant(value: unknown): value is string {
  if (!matches(value, INSTANT)) return false;
  const ms = Date.parse(value);
  return !Number.isNaN(ms) && new Date(ms).toISOString() === value;
}

/** A server time (RFC 3339) in milliseconds, or null. */
export function serverMsOf(value: unknown): number | null {
  if (!matches(value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/))
    return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

export function parseManifest(body: unknown): PricingManifest | null {
  const m = fieldsOf(body);
  if (m === null) return null;
  const serverMs = serverMsOf(m['serverTime']);
  const freshness =
    m['freshness'] === undefined ? DEFAULT_FRESHNESS : parseFreshness(fieldsOf(m['freshness']));
  if (serverMs === null || freshness === null) return null;
  if (!isOneOf(m['authority'], ['legacy', 'pricing'])) return null;
  const head = { authority: m['authority'], serverMs, freshness };
  if (m['storeRevision'] === null) return { ...head, target: null };
  const pair = pairOf(m);
  const { contentHash, entryCount } = m;
  if (pair === null || !matches(contentHash, CONTENT_HASH) || !isCount(entryCount)) return null;
  return { ...head, target: { pair, contentHash, entryCount } };
}

function pairOf(fields: Fields): PricingPair | null {
  const { storeRevision: revision, timeBasisEpoch: epoch } = fields;
  return isPositive(revision) && isCount(epoch) ? { revision, epoch } : null;
}

/** A value outside the till's bounds is clamped, never refused (spec 043 §7.2). */
function parseFreshness(f: Fields | null): PricingFreshness | null {
  if (f === null || !isOneOf(f['offlineMode'], ['allow_cached', 'deny_if_stale', 'online_only'])) {
    return null;
  }
  const { maxStalenessSeconds, warnAfterSeconds, onlineWindowSeconds, pollIntervalSeconds } = f;
  const policyRevisionId = f['policyRevisionId'];
  if (
    !isPositive(maxStalenessSeconds) ||
    !isPositive(warnAfterSeconds) ||
    !isPositive(onlineWindowSeconds) ||
    !isPositive(pollIntervalSeconds) ||
    !(policyRevisionId === null || matches(policyRevisionId, POLICY_REVISION))
  ) {
    return null;
  }
  const pollS = Math.min(Math.max(pollIntervalSeconds, POLL_MIN_S), POLL_MAX_S);
  return {
    offlineMode: f['offlineMode'],
    maxStalenessSeconds: Math.min(maxStalenessSeconds, MAX_STALENESS_CEILING_S),
    warnAfterSeconds,
    onlineWindowSeconds: Math.max(onlineWindowSeconds, pollS + ONLINE_WINDOW_MARGIN_S),
    pollIntervalSeconds: pollS,
    policyRevisionId,
  };
}

export function parsePage(body: unknown): PricingPage | null {
  const p = fieldsOf(body);
  const pair = p === null ? null : pairOf(p);
  if (p === null || pair === null || !Array.isArray(p['entries'])) return null;
  const segments: PricingSegment[] = [];
  for (const entry of p['entries'] as unknown[]) {
    const read = parseEntry(entry);
    if (read === null) return null;
    for (const segment of read) segments.push(segment);
  }
  const page = { pair, entryCount: p['entries'].length, segments };
  const { nextPageToken, contentHash, entryCount } = p;
  if (matches(nextPageToken, PAGE_TOKEN)) return { ...page, nextPageToken, total: null };
  if (nextPageToken !== null || !matches(contentHash, CONTENT_HASH) || !isCount(entryCount)) {
    return null;
  }
  return { ...page, nextPageToken, total: { contentHash, entryCount } };
}

function parseEntry(value: unknown): PricingSegment[] | null {
  const e = fieldsOf(value);
  if (e === null || !matches(e['productId'], UUID) || e['sellUnit'] !== 'each') return null;
  if (!Array.isArray(e['segments']) || e['segments'].length === 0) return null;
  const segments: PricingSegment[] = [];
  for (const raw of e['segments'] as unknown[]) {
    const segment = parseSegment(raw, e['productId'], e['sellUnit']);
    if (segment === null) return null;
    segments.push(segment);
  }
  return segments;
}

function parseSegment(value: unknown, productId: string, sellUnit: string): PricingSegment | null {
  const s = fieldsOf(value);
  const p = fieldsOf(s?.['provenance']);
  if (s === null || p === null) return null;
  const { from, to, amount, currencyCode, taxPriceBasis } = s;
  const { sourceScope, priceEventId, priceKind, pricingRevision } = p;
  if (!isInstant(from) || !(to === null || isInstant(to))) return null;
  if (!matches(amount, AMOUNT) || !matches(currencyCode, CURRENCY)) return null;
  if (!isOneOf(taxPriceBasis, ['inclusive', 'exclusive'])) return null;
  if (p['origin'] !== 'pricing' || priceKind !== 'regular') return null;
  if (!isOneOf(sourceScope, ['book', 'zone', 'store']) || !matches(priceEventId, UUID)) return null;
  if (!isPositive(pricingRevision)) return null;
  return {
    productId,
    sellUnit,
    from,
    to,
    amount,
    currencyCode,
    taxPriceBasis,
    sourceScope,
    priceEventId,
    priceKind,
    pricingRevision,
  };
}

/** The price in minor units, or null when it is not a whole number of them (`12.5000` EGP is). */
export function minorUnitsOf(amount: string, currencyCode: string): number | null {
  const shortest = amount.includes('.') ? amount.replace(/\.?0+$/, '') : amount;
  return decimalStringToMinorUnits(shortest, exponentFor(currencyCode));
}

/**
 * Checks and hashes a whole price list, fed its segments in `(productId, sellUnit, from)` order
 * (`contentHash`, pinned in the contract's info section).
 */
export class ProjectionCheck {
  private readonly hash: Hash = createHash('sha256');
  private previous: PricingSegment | null = null;
  private entries = 0;

  constructor(private readonly revision: number) {}

  /** False when the list breaks a rule of spec 043 §5.3 step 4. */
  add(s: PricingSegment): boolean {
    const before = this.previous;
    this.previous = s;
    this.hash.update(
      `${JSON.stringify([
        s.productId,
        s.sellUnit,
        s.from,
        s.to,
        s.amount,
        s.currencyCode,
        s.taxPriceBasis,
        'pricing',
        s.sourceScope,
        s.priceEventId,
        s.priceKind,
        s.pricingRevision,
      ])}\n`,
    );
    const sameEntry = before?.productId === s.productId && before.sellUnit === s.sellUnit;
    if (!sameEntry) this.entries += 1;
    if (sameEntry && (before.to === null || before.to > s.from)) return false;
    if (before !== null && before.currencyCode !== s.currencyCode) return false;
    return s.pricingRevision === this.revision && minorUnitsOf(s.amount, s.currencyCode) !== null;
  }

  /** Call once, after the last segment. */
  total(): { readonly contentHash: string; readonly entryCount: number } {
    return { contentHash: `sha256:${this.hash.digest('hex')}`, entryCount: this.entries };
  }
}
