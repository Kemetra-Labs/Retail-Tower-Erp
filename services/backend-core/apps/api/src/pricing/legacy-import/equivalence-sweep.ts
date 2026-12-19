/**
 * RT-1485 PR-11 core / PR-V1 — the read-only equivalence sweep of one tenant (spec 044 §5.1–§5.4).
 * It runs on the caller's client inside the tenant's transaction (RLS) and writes nothing.
 *
 * Sweep set (§5.1): every `(Store × live product)` pair over ALL the tenant's Stores, active or not,
 * plus a Book-layer check for every live product, resolved from Book-scope events only (Zone and
 * Store events never reach it) at a Store-less key in the MC-1 zone (the
 * westernmost Store zone now, or the reference zone recorded by the last import for a tenant with no
 * Store): the price a future Store would inherit.
 *
 * Legacy side: the `COALESCE` of the live override's price and the product price (the catalogue
 * read-down's rule, before the sellable filter). Pricing side: the spec 041 resolver at
 * `(now, head revision)`. Each pair is classified by `equivalence.ts`. `import_lag` uses the last
 * import's change-log watermark (§5.3).
 *
 * Pricing bundle B adds two checks to the same sweep, both blocking a cutover:
 *   - the wire-amount check: for an equal priced pair, the amount string the read-down emits for
 *     the legacy value (`normalizeAmount`) must be the same decimal as the resolver amount
 *     (`equivalence.ts` `checkWireAmount`), so a rendering that drops a significant digit cannot
 *     pass at `numeric(19,4)` and charge a till a different amount;
 *   - a second pass at the next future event boundary: the earliest future `effective_from` among
 *     the visible events, each read only for the keys it can price (a Book event every key; a
 *     Zone event only a Store that is in that Zone at the start instant, by its live visible
 *     membership or else the default Zone, as the resolver reads it, and never the Book-layer key; a Store event its own Store), a `store_local` bound in each such
 *     key's zone. An event no key can price never moves the boundary. Resolved
 *     against the same legacy side. A scheduled price that already diverges from legacy blocks
 *     the flip instead of surfacing after it. Reported separately as `futureBoundary`, null when
 *     no visible event starts in the future. Event ends (`effective_to`) and Zone membership
 *     boundaries are not swept: only the next start.
 *
 * The report holds counts by class and the first `sample` pairs of each non-equal class, with ids
 * and statuses only (no price, no name; §XIV). The projection-level check of §5.2 waits for the
 * spec 043 store projection (PR-06), and the shadow on read-down, the nightly job and the metric
 * for PR-11's runtime half.
 */
import type { PoolClient } from "pg";

import { changeLogPairsSince, liveProductIds, normalizeAmount, readLegacyPrices } from "../../catalog";
import { allStoreZones } from "../../stores";
import { loadBook, loadEvents, loadMemberships } from "../inquiry/price-inquiry.repository";
import { isStoreMembership, membershipInterval, resolvePrice } from "../resolution/resolve";
import { localWallClockToInstant } from "../resolution/store-local-time";
import type { PriceResolution, ResolutionPriceEvent, ResolutionStore, ResolutionZoneMembership } from "../resolution/types";
import { BLOCKS_CUTOVER, checkWireAmount, classifyPair, type LegacyValue, type PairClass } from "./equivalence";
import { westernmost } from "./legacy-import-plan";
import { headRevision } from "./legacy-import.repository";

type Queryable = Pick<PoolClient, "query">;

/** The Store-less key of the Book-layer check. */
const BOOK_LAYER = "book";
const PRODUCT_BATCH = 1_000;

interface SweepPair {
  /** A Store id, or `book` for the Book-layer check. */
  readonly store: string;
  readonly productId: string;
  readonly cls: Exclude<PairClass, "equal">;
  readonly legacy: LegacyValue["status"];
  readonly pricing: string;
}

/** One priced pair whose emitted amount string is not the resolver amount (ids and statuses only). */
interface WireAmountPair {
  readonly store: string;
  readonly productId: string;
  readonly legacy: LegacyValue["status"];
  readonly pricing: string;
}

/** The wire-amount check of one pass: priced pairs checked, mismatches, and the first samples. */
interface WireAmountReport {
  readonly checked: number;
  readonly mismatches: number;
  readonly samples: readonly WireAmountPair[];
}

/** One sweep pass at one instant. `cutoverReady` is this pass alone: no blocking class, no wire mismatch. */
interface PassReport {
  readonly pairs: number;
  readonly counts: Readonly<Record<PairClass, number>>;
  readonly wireAmount: WireAmountReport;
  readonly cutoverReady: boolean;
  readonly samples: readonly SweepPair[];
}

/** The second pass, at the next future event boundary. */
interface FutureBoundaryReport extends PassReport {
  readonly at: string;
}

interface SweepReport {
  readonly tenantId: string;
  readonly at: string;
  readonly headRevision: number | null;
  readonly watermark: number | null;
  readonly bookZone: string | null;
  readonly stores: number;
  readonly products: number;
  readonly pairs: number;
  readonly counts: Readonly<Record<PairClass, number>>;
  /** The wire-amount check of the pass at `at`. */
  readonly wireAmount: WireAmountReport;
  /** The pass at the next future event boundary, or null when no visible event starts in the future. */
  readonly futureBoundary: FutureBoundaryReport | null;
  /** No class that blocks a cutover (§5.3) has a pair, no wire mismatch, in either pass. */
  readonly cutoverReady: boolean;
  readonly samples: readonly SweepPair[];
}

export type SweepResult = SweepReport | { readonly refused: "not_imported" };

const statusOf = (r: PriceResolution): string => (r.status === "priced" ? "priced" : `${r.status}:${r.reason}`);

/** The tenant's last import run (watermark and the recorded zones), or null before the first. */
async function lastRun(client: Queryable, tenantId: string): Promise<{ watermark: number; referenceZone: string | null } | null> {
  const r = await client.query<{ change_log_sequence: string; reference_zone: string | null }>(
    `SELECT change_log_sequence::text, NULLIF(counts->>'referenceZone', '') AS reference_zone FROM pricing_import_runs
      WHERE tenant_id = $1::uuid ORDER BY import_instant DESC, created_at DESC LIMIT 1`,
    [tenantId],
  );
  const row = r.rows[0];
  return row === undefined ? null : { watermark: Number(row.change_log_sequence), referenceZone: row.reference_zone };
}

/** Legacy per pair: the live override's price, else the product's, else unpriced. */
function legacyIndex(legacy: Awaited<ReturnType<typeof readLegacyPrices>>) {
  const product = new Map(legacy.book.map((r) => [r.productId, r]));
  const override = new Map(legacy.store.map((r) => [`${r.storeId}|${r.productId}`, r]));
  return (store: string, productId: string): LegacyValue => {
    const o = override.get(`${store}|${productId}`);
    if (o !== undefined) return { status: "priced", price: o.price, currencyCode: o.currencyCode, source: "override" };
    const p = product.get(productId);
    return p === undefined ? { status: "unpriced" } : { status: "priced", price: p.price, currencyCode: p.currencyCode, source: "product" };
  };
}

interface SweepInputs {
  readonly stores: readonly { id: string; timezone: string }[];
  readonly bookZone: string | null;
  readonly products: readonly string[];
  readonly legacyOf: (store: string, productId: string) => LegacyValue;
  readonly lag: ReadonlySet<string>;
  readonly head: number | null;
  readonly book: Awaited<ReturnType<typeof loadBook>>;
}

async function loadInputs(client: Queryable, tenantId: string, at: Date, run: { watermark: number; referenceZone: string | null }): Promise<SweepInputs> {
  const stores = await allStoreZones(client, tenantId);
  const lagPairs = await changeLogPairsSince(client, tenantId, run.watermark);
  return {
    stores,
    bookZone: stores.length > 0 ? westernmost(stores.map((s) => s.timezone), at) : run.referenceZone,
    products: await liveProductIds(client, tenantId),
    legacyOf: legacyIndex(await readLegacyPrices(client, tenantId)),
    lag: new Set(lagPairs.map((p) => `${p.storeId ?? "*"}|${p.productId}`)),
    head: await headRevision(client, tenantId),
    book: await loadBook(client, tenantId),
  };
}

/** The events of `batch` at `revision`, by product. */
async function eventsByProduct(client: Queryable, tenantId: string, input: SweepInputs, batch: string[], revision: number) {
  const byProduct = new Map<string, ResolutionPriceEvent[]>();
  if (input.book === null) return byProduct;
  const { events } = await loadEvents(client, { tenantId, bookId: input.book.id, storeId: null, productIds: batch, sellUnit: "each", revision });
  for (const e of events) {
    const list = byProduct.get(e.productId);
    if (list === undefined) byProduct.set(e.productId, [e]);
    else list.push(e);
  }
  return byProduct;
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string | null): Map<string | null, T[]> {
  const out = new Map<string | null, T[]>();
  for (const item of items) {
    const list = out.get(keyOf(item));
    if (list === undefined) out.set(keyOf(item), [item]);
    else list.push(item);
  }
  return out;
}

/**
 * One product's resolver inputs per key. A Store gets the shared Book and Zone events plus only its
 * own Store events and memberships (the resolver would discard the others, after converting their
 * bounds). The §5.1 Book-layer check gets Book-scope events only, so a Zone event cannot hide a Book
 * price.
 */
function keyData(book: SweepInputs["book"], membershipsByStore: ReadonlyMap<string | null, ResolutionZoneMembership[]>, events: ResolutionPriceEvent[]) {
  const byStore = groupBy(events, (e) => (e.scope === "store" ? e.storeId : null));
  const shared = byStore.get(null) ?? [];
  const bookOnly = { book, memberships: [], events: shared.filter((e) => e.scope === "book") };
  return (key: string) =>
    key === BOOK_LAYER
      ? bookOnly
      : { book, memberships: membershipsByStore.get(key) ?? [], events: [...shared, ...(byStore.get(key) ?? [])] };
}

/**
 * The Price Zone the resolver's Zone step reads for a key at an instant: the Store's one visible
 * membership live at that instant, else the Book's default Zone. Null for the Book-layer key, a
 * tenant with no Book, or an ambiguous membership (the resolver prices no Zone layer then).
 */
export type ZoneAt = (key: ResolutionStore, instantMs: number) => string | null;

export function zoneLookup(
  book: SweepInputs["book"],
  membershipsByStore: ReadonlyMap<string | null, readonly ResolutionZoneMembership[]>,
  revision: number,
): ZoneAt {
  return (key, instantMs) => {
    if (key.id === BOOK_LAYER || book === null) return null;
    const live = (membershipsByStore.get(key.id) ?? []).filter((m) => {
      if (!isStoreMembership(m, key, book.id, revision)) return false;
      const { from, to } = membershipInterval(m);
      return from <= instantMs && (to === null || instantMs < to);
    });
    if (live.length > 1) return null;
    return live.length === 1 ? live[0]!.priceZoneId : book.defaultZoneId;
  };
}

/** The keys an event's scope can price: a Book event any key, a Zone event any Store, a Store event its Store. */
function keysInScope(event: ResolutionPriceEvent, keys: readonly ResolutionStore[]): readonly ResolutionStore[] {
  if (event.scope === "book") return keys;
  if (event.scope === "store") return keys.filter((k) => k.id === event.storeId);
  return keys.filter((k) => k.id !== BOOK_LAYER);
}

/** The event's start as an instant for `key`: `absolute` as is, `store_local` read in the key's zone. */
function startFor(event: ResolutionPriceEvent, key: ResolutionStore): number | null {
  if (event.timeBasis === "absolute") return event.effectiveFrom === null ? null : event.effectiveFrom.getTime();
  return event.effectiveFromLocal === null ? null : localWallClockToInstant(event.effectiveFromLocal, key.timezone).getTime();
}

/**
 * The instants at which a visible event starts for the keys it can price, one per distinct
 * instant. A Zone event's start counts for a Store only when, at that very instant, the Store is
 * in that Zone as the resolver reads it ({@link zoneLookup}): its live membership, or the default
 * Zone when it has none. So neither a Zone the Store is not in at that instant (a default-Zone event
 * for a Store with a membership elsewhere, or a membership outside its interval) nor the Book-layer
 * key can pull the second pass to an instant at which nothing the sweep checks changes.
 */
export function eventStartInstants(event: ResolutionPriceEvent, keys: readonly ResolutionStore[], zoneAt: ZoneAt): number[] {
  const out = new Set<number>();
  for (const key of keysInScope(event, keys)) {
    const startMs = startFor(event, key);
    if (startMs === null) continue;
    if (event.scope === "zone" && (event.priceZoneId === null || zoneAt(key, startMs) !== event.priceZoneId)) continue;
    out.add(startMs);
  }
  return [...out];
}

/** The earliest visible event start strictly after `afterMs` among `byProduct`, folded into `current`. */
function earliestFutureStart(
  byProduct: ReadonlyMap<string, readonly ResolutionPriceEvent[]>,
  keys: readonly ResolutionStore[],
  zoneAt: ZoneAt,
  afterMs: number,
  current: number | null,
): number | null {
  let next = current;
  for (const events of byProduct.values()) {
    for (const event of events) {
      for (const startMs of eventStartInstants(event, keys, zoneAt)) {
        if (startMs > afterMs && (next === null || startMs < next)) next = startMs;
      }
    }
  }
  return next;
}

/** Runs the sweep at `at`. Refuses a tenant with no import run (no watermark, no MC-1 zone). */
export async function runEquivalenceSweep(client: Queryable, tenantId: string, at: Date, sample = 20): Promise<SweepResult> {
  const run = await lastRun(client, tenantId);
  if (run === null) return { refused: "not_imported" };
  const input = await loadInputs(client, tenantId, at, run);
  const { book, products, bookZone } = input;
  const revision = input.head ?? 0;
  const memberships = book === null ? [] : await loadMemberships(client, { tenantId, bookId: book.id, storeId: null, revision });
  const membershipsByStore = groupBy(memberships, (m) => m.storeId);

  const keys: ResolutionStore[] = input.stores.map((s) => ({ id: s.id, tenantId, timezone: s.timezone }));
  if (bookZone !== null) keys.push({ id: BOOK_LAYER, tenantId, timezone: bookZone });
  const zoneAt = zoneLookup(book, membershipsByStore, revision);
  // The events of each product batch, loaded once by the first pass and reused by the second
  // (both resolve at the same head revision, so the rows are identical).
  const batches = new Map<number, Map<string, ResolutionPriceEvent[]>>();
  const batchEvents = async (i: number, batch: string[]): Promise<Map<string, ResolutionPriceEvent[]>> => {
    const cached = batches.get(i);
    if (cached !== undefined) return cached;
    const loaded = await eventsByProduct(client, tenantId, input, batch, revision);
    batches.set(i, loaded);
    return loaded;
  };

  /**
   * One pass at `passAt`, against the same legacy side. With `collectBoundary`, also the earliest
   * visible event start strictly after `at` (the next future boundary), or null when there is none.
   */
  async function pass(passAt: Date, collectBoundary: boolean): Promise<{ report: PassReport; nextBoundary: Date | null }> {
    const counts: Record<PairClass, number> = { equal: 0, reason_only: 0, import_lag: 0, blocked_exception: 0, unexplained: 0 };
    const samples: SweepPair[] = [];
    const wireSamples: WireAmountPair[] = [];
    let wireChecked = 0;
    let wireMismatches = 0;
    let nextBoundaryMs: number | null = null;
    // Wire check only where amounts agree: a divergent pair already blocks via its class, and
    // counting it here too would double-report the divergence as a rendering defect.
    const tallyWire = (key: ResolutionStore, productId: string, legacy: LegacyValue, pricing: PriceResolution): void => {
      const emitted = legacy.status === "priced" ? normalizeAmount(legacy.price, legacy.currencyCode) : "";
      const wire = checkWireAmount(legacy, emitted, pricing);
      if (wire === "not_priced") return;
      wireChecked++;
      if (wire !== "mismatch") return;
      wireMismatches++;
      if (wireSamples.length < sample) wireSamples.push({ store: key.id, productId, legacy: legacy.status, pricing: statusOf(pricing) });
    };
    for (let i = 0; i < products.length; i += PRODUCT_BATCH) {
      const batch = products.slice(i, i + PRODUCT_BATCH);
      const byProduct = await batchEvents(i, batch);
      if (collectBoundary) nextBoundaryMs = earliestFutureStart(byProduct, keys, zoneAt, at.getTime(), nextBoundaryMs);
      for (const productId of batch) {
        const dataFor = keyData(book, membershipsByStore, byProduct.get(productId) ?? []);
        for (const key of keys) {
          const pricing = resolvePrice(productId, "each", key, passAt, revision, dataFor(key.id));
          const legacy = input.legacyOf(key.id === BOOK_LAYER ? "" : key.id, productId);
          const cls = classifyPair(legacy, pricing, input.lag.has(`*|${productId}`) || input.lag.has(`${key.id}|${productId}`));
          counts[cls]++;
          if (cls !== "equal" && counts[cls] <= sample) samples.push({ store: key.id, productId, cls, legacy: legacy.status, pricing: statusOf(pricing) });
          if (cls === "equal") tallyWire(key, productId, legacy, pricing);
        }
      }
    }
    return {
      report: {
        pairs: products.length * keys.length,
        counts,
        wireAmount: { checked: wireChecked, mismatches: wireMismatches, samples: wireSamples },
        cutoverReady: [...BLOCKS_CUTOVER].every((c) => counts[c] === 0) && wireMismatches === 0,
        samples,
      },
      nextBoundary: nextBoundaryMs === null ? null : new Date(nextBoundaryMs),
    };
  }

  const first = await pass(at, true);
  const futureBoundary: FutureBoundaryReport | null =
    first.nextBoundary === null ? null : { at: first.nextBoundary.toISOString(), ...(await pass(first.nextBoundary, false)).report };
  return {
    tenantId,
    at: at.toISOString(),
    headRevision: input.head,
    watermark: run.watermark,
    bookZone,
    stores: input.stores.length,
    products: products.length,
    pairs: first.report.pairs,
    counts: first.report.counts,
    wireAmount: first.report.wireAmount,
    futureBoundary,
    cutoverReady: first.report.cutoverReady && (futureBoundary === null || futureBoundary.cutoverReady),
    samples: first.report.samples,
  };
}
