/**
 * RTV-21 — R1, the tenant's authority back to `legacy` (spec 044 §8.2), in one transaction:
 *
 *   1. The publish lock, without waiting. Resolve every Store and the Book layer at `(now, head)`.
 *   2. Lock the legacy rows, then the authority row; set `legacy`, so the freeze lets the legacy side move.
 *   3. Reverse projection: each live product's Book price into its default price, and each Store whose
 *      price differs into its override.
 *   4. Check that legacy now equals Pricing, without trusting step 3.
 *   5. The delta import: it ends Zone events, cancels future ones and supersedes authored ones.
 *   6. The full sweep again, both passes; then a fresh flip value, the run row and the audit row.
 *
 * A projection mismatch is only reported: under `legacy` no till reads the pricing projection.
 */
import { newId } from "@data-pulse-2/shared";
import type { PoolClient } from "pg";

import { lockLegacyOverrides, lockLegacyProducts, readLegacyPrices, reverseProjectPrice } from "../../catalog";
import { allStoreZones } from "../../stores";
import { BLOCKS_CUTOVER, type PairClass } from "../legacy-import/equivalence";
import { resolveSweepSet, runEquivalenceSweep, type SweepOptions, type SweepResult } from "../legacy-import/equivalence-sweep";
import { runLegacyImport } from "../legacy-import/legacy-import";
import { lastImportRun, retailBook } from "../legacy-import/legacy-import.repository";
import type { PriceResolution } from "../resolution/types";
import { tryLockPricingPublish } from "../pricing-publish-lock";
import { endingItems, nextBoundary } from "./boundaries";
import {
  attempt,
  deadline,
  DryRun,
  limitTransaction,
  lockAuthority,
  nextFlipValue,
  recordRun,
  Refusal,
  setAuthority,
  type Actor,
  type CutoverOutcome,
  type PricingRunner,
} from "./runs";

interface RollbackRequest {
  readonly actor: Actor;
  readonly dryRun: boolean;
  /** A price the resolver cannot decide becomes no price, instead of stopping the rollback. */
  readonly unpricedOnError: boolean;
  /** The operator accepts that a price or Zone membership with an end stays for good on legacy. */
  readonly acceptOpenEnded: boolean;
  readonly maxSeconds: number;
}

/** What the reverse projection has to write for one product. */
interface ProductTarget {
  /** The product's default price: the Book-layer price, or null when some Store must show none. */
  readonly book: string | null;
  /** The override of each Store whose price differs from {@link book}; a Store absent here has none. */
  readonly stores: ReadonlyMap<string, string>;
}

interface Resolved {
  book: string | null;
  readonly stores: Map<string, string | null>;
}

export function targetOf(resolved: Resolved): ProductTarget {
  // Legacy shows the default price wherever no override has one, so a Store without a price forbids a default.
  const book = [...resolved.stores.values()].includes(null) ? null : resolved.book;
  const stores = new Map<string, string>();
  for (const [storeId, price] of resolved.stores) if (price !== null && price !== book) stores.set(storeId, price);
  return { book, stores };
}

type ImportRun = NonNullable<Awaited<ReturnType<typeof lastImportRun>>>;

interface Unresolved {
  readonly productId: string;
  readonly storeId: string | null;
}

function priceOf(resolution: PriceResolution, productId: string, storeId: string | null, unpricedOnError: boolean, errors: Unresolved[]): string | null {
  if (resolution.status === "priced") return resolution.price;
  if (resolution.status === "unpriced") return null;
  errors.push({ productId, storeId });
  if (!unpricedOnError) throw new Refusal("price_not_resolvable", { productId, storeId });
  return null;
}

type Report = Extract<SweepResult, { tenantId: string }>;

/** What blocks R1: a pair that legacy does not show as Pricing does, at any pass. */
function mismatches(sweep: Report): Record<string, unknown> | null {
  const passes = sweep.futureBoundary === null ? [sweep] : [sweep, sweep.futureBoundary];
  const bad = passes.filter((p) => p.wireAmount.mismatches > 0 || [...BLOCKS_CUTOVER].some((c: PairClass) => p.counts[c] > 0));
  if (bad.length === 0) return null;
  return { passes: bad.map((p) => ({ counts: p.counts, wireAmountMismatches: p.wireAmount.mismatches, samples: p.samples })) };
}

/** The database's clock now, to the millisecond the import keeps. */
async function clockNow(client: PoolClient): Promise<Date> {
  return (await client.query<{ at: Date }>("SELECT date_trunc('milliseconds', clock_timestamp()) AS at")).rows[0]!.at;
}

/** Step 1's second half: what every Store and the Book layer resolve to now. */
async function resolveAll(client: PoolClient, req: RollbackRequest, at: Date, run: ImportRun) {
  const resolved = new Map<string, Resolved>();
  const unresolved: Unresolved[] = [];
  await resolveSweepSet(client, req.actor.tenantId, at, run, (storeId, productId, resolution) => {
    let product = resolved.get(productId);
    if (product === undefined) resolved.set(productId, (product = { book: null, stores: new Map() }));
    const price = priceOf(resolution, productId, storeId, req.unpricedOnError, unresolved);
    if (storeId === null) product.book = price;
    else product.stores.set(storeId, price);
  });
  return { resolved, unresolved };
}

/** Whether the legacy row already holds `price` in the Book's currency (no row holds no price). */
function holds(row: { price: string; currencyCode: string } | undefined, price: string | null, currencyCode: string): boolean {
  if (row === undefined) return price === null;
  return row.price === price && row.currencyCode === currencyCode;
}

/** Step 3: the reverse projection, writing only the rows that differ. */
async function reverseProject(client: PoolClient, actor: Actor, currencyCode: string, resolved: ReadonlyMap<string, Resolved>, check: () => void) {
  const before = await readLegacyPrices(client, actor.tenantId);
  const defaults = new Map(before.book.map((r) => [r.productId, r]));
  const overrides = new Map(before.store.map((r) => [`${r.storeId}|${r.productId}`, r]));
  const base = { tenantId: actor.tenantId, currencyCode, actorUserId: actor.actorUserId, correlationId: actor.correlationId };
  const clearedDefaults = new Set<string>();
  const writtenOverrides: { storeId: string; productId: string }[] = [];
  let writtenDefaults = 0;
  for (const [productId, pair] of resolved) {
    const target = targetOf(pair);
    if (target.book === null && pair.book !== null) clearedDefaults.add(productId);
    if (!holds(defaults.get(productId), target.book, currencyCode)) {
      await reverseProjectPrice(client, { ...base, productId, storeId: null, price: target.book });
      writtenDefaults++;
    }
    for (const storeId of pair.stores.keys()) {
      const price = target.stores.get(storeId) ?? null;
      if (holds(overrides.get(`${storeId}|${productId}`), price, currencyCode)) continue;
      await reverseProjectPrice(client, { ...base, productId, storeId, price });
      writtenOverrides.push({ storeId, productId });
    }
    check();
  }
  return { writtenDefaults, writtenOverrides, clearedDefaults };
}

/** Steps 4 and 6: a sweep that must find legacy showing what Pricing shows. */
async function requireEqual(client: PoolClient, tenantId: string, at: Date, reason: string, options: SweepOptions): Promise<Report> {
  const sweep = await runEquivalenceSweep(client, tenantId, at, 20, options);
  if ("refused" in sweep) throw new Refusal("not_imported");
  const wrong = mismatches(sweep);
  if (wrong !== null) throw new Refusal(reason, wrong);
  return sweep;
}

/** Step 2: the legacy rows locked first (a writer holds its row before it reads the authority), then `legacy`. */
async function takeBack(client: PoolClient, tenantId: string): Promise<void> {
  await lockLegacyProducts(client, tenantId);
  await lockLegacyOverrides(client, tenantId, (await allStoreZones(client, tenantId)).map((s) => s.id));
  const authority = await lockAuthority(client, tenantId);
  if (authority !== "pricing") throw new Refusal("authority_not_pricing", { authority });
  // Uncommitted until the end: the publish guard and the legacy import of this transaction read it.
  await client.query(`UPDATE tenant_pricing_authority SET authority = 'legacy' WHERE tenant_id = $1::uuid`, [tenantId]);
}

async function rollbackSteps(client: PoolClient, req: RollbackRequest, runId: string, startedAt: Date): Promise<Record<string, unknown>> {
  const { actor } = req;
  const { tenantId } = actor;
  const check = deadline(req.maxSeconds);
  await limitTransaction(client, req.maxSeconds);
  if (!(await tryLockPricingPublish(client, tenantId))) throw new Refusal("publish_lock_busy");
  const run = await lastImportRun(client, tenantId);
  const book = await retailBook(client, tenantId);
  if (run === null || book === null) throw new Refusal("not_imported");
  await takeBack(client, tenantId);

  // The clock after the locks, not the transaction's start: a price that started while we waited is current.
  const at = await clockNow(client);
  const becomesPermanent = await endingItems(client, tenantId, at);
  if (becomesPermanent.length > 0 && !req.acceptOpenEnded && !req.dryRun) {
    throw new Refusal("time_limits_would_be_lost", { count: becomesPermanent.length, items: becomesPermanent.slice(0, 50) });
  }
  const zones = (await allStoreZones(client, tenantId)).map((s) => s.timezone);
  const boundary = await nextBoundary(client, tenantId, at, run.referenceZone === null ? zones : [...zones, run.referenceZone]);
  const { resolved, unresolved } = await resolveAll(client, req, at, run);
  check();
  const written = await reverseProject(client, actor, book.currencyCode, resolved, check);

  const options = { errorAsUnpriced: req.unpricedOnError, checkpoint: check };
  // Before the delta import: the future events are still there, and so is the Book price of a cleared default.
  await requireEqual(client, tenantId, at, "reverse_projection_mismatch", { ...options, futurePass: false, bookLayerSkip: written.clearedDefaults });
  check();

  const imported = await runLegacyImport(client, {
    tenantId,
    inputs: { currencyCode: book.currencyCode, taxPriceBasis: book.taxPriceBasis as "inclusive" | "exclusive", referenceZone: run.referenceZone },
    actorUserId: actor.actorUserId,
    correlationId: actor.correlationId,
    at,
    dryRun: false,
    caller: "rollback",
  });
  if (imported.outcome === "refused") throw new Refusal(`import_${imported.reason}`, imported.detail);
  check();
  const last = await requireEqual(client, tenantId, imported.at, "sweep_not_equal", options);

  const report = {
    importRunId: imported.runId,
    revisionNo: imported.revisionNo,
    defaultPricesWritten: written.writtenDefaults,
    overridesWritten: written.writtenOverrides,
    defaultPricesCleared: [...written.clearedDefaults],
    cancelledEventIds: imported.cancelledEventIds,
    unresolved,
    becomesPermanent,
    projectionMismatches: last.projection.mismatches,
    sweep: { pairs: last.pairs, counts: last.counts },
  };
  // A price that starts or ends during the run is on tills already; the rows written here predate it.
  const stillCurrent = async () => {
    check();
    if (boundary !== null && boundary.getTime() <= (await clockNow(client)).getTime()) {
      throw new Refusal("price_changed_during_rollback", { boundary: boundary.toISOString() });
    }
  };
  await stillCurrent();
  if (req.dryRun) throw new DryRun(report);
  const flipSequence = await nextFlipValue(client);
  await recordRun(client, actor, { id: runId, kind: "rollback", outcome: "succeeded", startedAt, revisionNo: imported.revisionNo, flipSequence, report });
  await setAuthority(client, actor, { authority: "legacy", flipSequence, runId, revisionNo: imported.revisionNo, reason: "rollback" });
  // Again as the last statement: only the COMMIT follows.
  await stillCurrent();
  return report;
}

export async function runRollback(runner: PricingRunner, req: RollbackRequest): Promise<CutoverOutcome> {
  const runId = newId();
  const startedAt = new Date();
  return attempt({ kind: "rollback", actor: req.actor, runner, runId, record: !req.dryRun }, (client) =>
    rollbackSteps(client, req, runId, startedAt),
  );
}
