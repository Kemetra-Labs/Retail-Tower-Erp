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
 * The report holds counts by class and the first `sample` pairs of each non-equal class, with ids
 * and statuses only (no price, no name; §XIV). The projection-level check of §5.2 waits for the
 * spec 043 store projection (PR-06), and the shadow on read-down, the nightly job and the metric
 * for PR-11's runtime half.
 */
import type { PoolClient } from "pg";

import { changeLogPairsSince, liveProductIds, readLegacyPrices } from "../../catalog";
import { allStoreZones } from "../../stores";
import { loadBook, loadEvents, loadMemberships } from "../inquiry/price-inquiry.repository";
import { resolvePrice } from "../resolution/resolve";
import type { PriceResolution, ResolutionPriceEvent, ResolutionStore, ResolutionZoneMembership } from "../resolution/types";
import { BLOCKS_CUTOVER, classifyPair, type LegacyValue, type PairClass } from "./equivalence";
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
  /** No class that blocks a cutover (§5.3) has a pair. */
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
  const counts: Record<PairClass, number> = { equal: 0, reason_only: 0, import_lag: 0, blocked_exception: 0, unexplained: 0 };
  const samples: SweepPair[] = [];
  for (let i = 0; i < products.length; i += PRODUCT_BATCH) {
    const batch = products.slice(i, i + PRODUCT_BATCH);
    const byProduct = await eventsByProduct(client, tenantId, input, batch, revision);
    for (const productId of batch) {
      const dataFor = keyData(book, membershipsByStore, byProduct.get(productId) ?? []);
      for (const key of keys) {
        const pricing = resolvePrice(productId, "each", key, at, revision, dataFor(key.id));
        const legacy = input.legacyOf(key.id === BOOK_LAYER ? "" : key.id, productId);
        const cls = classifyPair(legacy, pricing, input.lag.has(`*|${productId}`) || input.lag.has(`${key.id}|${productId}`));
        counts[cls]++;
        if (cls !== "equal" && counts[cls] <= sample) samples.push({ store: key.id, productId, cls, legacy: legacy.status, pricing: statusOf(pricing) });
      }
    }
  }
  return {
    tenantId,
    at: at.toISOString(),
    headRevision: input.head,
    watermark: run.watermark,
    bookZone,
    stores: input.stores.length,
    products: products.length,
    pairs: products.length * keys.length,
    counts,
    cutoverReady: [...BLOCKS_CUTOVER].every((c) => counts[c] === 0),
    samples,
  };
}
