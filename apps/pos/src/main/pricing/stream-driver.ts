/**
 * RTV-20 B4 — keeps the till's price list current (spec 043 §5.3, §5.4, §7.1).
 *
 * One tick: read the manifest, set the trusted clock from its server time, and either count a check
 * (nothing changed) or download, verify and promote the new list. Whatever fails, the list in use stays
 * as it is, with its own check time, so an old list is never counted as fresh.
 *
 * After a good tick the next one runs after the served poll interval; after a failed one it backs off.
 */
import type { ServerReading, TrustedClock } from '../trusted-clock/trusted-clock.js';
import type { PricingStreamClient } from './pricing-stream-client.js';
import {
  PairingChanged,
  type AppliedState,
  type ApplyFailure,
  type PairingScope,
  type ProjectionStore,
} from './projection-store.js';
import {
  DEFAULT_FRESHNESS,
  parseManifest,
  parsePage,
  serverMsOf,
  type PricingManifest,
  type PricingPage,
  type PricingPair,
  type PricingTarget,
} from './wire.js';

const RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 300_000] as const;
/** A list can be replaced while it is downloaded. More often than this in one tick is not normal. */
const MAX_MANIFEST_READS = 4;
/** At 500 products a page, far more than any Store has. Ends a download whose pages never end. */
const MAX_PAGES = 5_000;

type TickResult =
  /** The till holds the current list, or there is none to hold. */
  | 'current'
  | 'applied'
  /** Backend-Core gave no usable answer, or the clock has no trusted time. */
  | 'unavailable'
  | 'failed'
  /** Not paired, revoked, re-paired during the tick, or stopping. */
  | 'skipped';

interface PricingStreamDriverDeps {
  readonly client: PricingStreamClient;
  readonly currentScope: () => PairingScope | null;
  readonly openStore: (scope: PairingScope, pause: () => Promise<void>) => ProjectionStore;
  /** Lets the rest of the till run between two steps of a long task. */
  readonly pause: () => Promise<void>;
  /** The one reader of the device token for sending (null unless paired, not revoked). */
  readonly readDeviceToken: () => Promise<string | null>;
  readonly clock: Pick<TrustedClock, 'observe' | 'read' | 'repairs'>;
  readonly monotonicMs: () => number;
  /** Called after a tick whose manifest answer was usable, with the next tick already planned. */
  readonly onManifestRead: () => void;
  readonly logger: {
    info(payload: Record<string, unknown>, message: string): void;
    warn(payload: Record<string, unknown>, message: string): void;
  };
}

/** What one tick works with: all of it belongs to the pairing the tick began in. */
interface Tick {
  readonly token: string;
  readonly store: ProjectionStore;
}

/** The driver is stopping: the database is about to close, so nothing more may touch it. */
class Stopped extends Error {}

const comparePairs = (a: PricingPair, b: PricingPair): number =>
  a.revision - b.revision || a.epoch - b.epoch;

const isHeld = (applied: AppliedState | null, target: PricingTarget): boolean =>
  applied !== null &&
  comparePairs(applied.pair, target.pair) === 0 &&
  applied.contentHash === target.contentHash;

/**
 * The manifest, or null when the answer does not count. Under `pricing` the tag is what vouches for the
 * list (`authority-switch.ts`): behind a proxy that strips it, the till would apply every list and
 * never switch.
 */
function usableManifest(body: unknown, etag: string | null): PricingManifest | null {
  const manifest = parseManifest(body);
  return manifest?.authority === 'pricing' && etag === null ? null : manifest;
}

/** Why a page cannot belong to the target list, or null. `entries` counts it and all pages before. */
function pageFault(page: PricingPage, target: PricingTarget, entries: number): ApplyFailure | null {
  if (comparePairs(page.pair, target.pair) !== 0) return 'page_inconsistent';
  if (entries > target.entryCount) return 'page_inconsistent';
  if (page.segments.some((s) => s.to !== null && s.to <= s.from)) return 'invalid_segment';
  const { total } = page;
  if (total === null) return null;
  const same = total.contentHash === target.contentHash && total.entryCount === target.entryCount;
  return same ? null : 'hash_mismatch';
}

export class PricingStreamDriver {
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private failures = 0;
  private manifestRead = false;
  private pollMs = DEFAULT_FRESHNESS.pollIntervalSeconds * 1_000;

  constructor(private readonly deps: PricingStreamDriverDeps) {}

  /** Run a tick now. During one, run another right after it. */
  requestTick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running !== null) {
      this.again = true;
      return this.running;
    }
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.again = false;
    this.running = this.runAndSchedule().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** For a caller that waits: the tick already running, or a new one. */
  checkNow(): Promise<void> {
    return this.running ?? this.requestTick();
  }

  /** For a caller that needs an answer from after now: waits out the running tick, then runs one. */
  async checkFresh(): Promise<void> {
    await this.running;
    await this.checkNow();
  }

  /** Synchronous, before the database closes: a request in flight then changes nothing. */
  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private async runAndSchedule(): Promise<void> {
    this.manifestRead = false;
    const result = await this.runTickOnce();
    if (this.stopped) return;
    const failed = result === 'failed' || result === 'unavailable';
    this.failures = failed ? this.failures + 1 : 0;
    const delayMs = failed
      ? RETRY_DELAYS_MS[Math.min(this.failures, RETRY_DELAYS_MS.length) - 1]
      : this.pollMs;
    this.timer = setTimeout(() => void this.requestTick(), this.again ? 0 : delayMs);
    this.announce();
  }

  private announce(): void {
    if (!this.manifestRead) return;
    try {
      this.deps.onManifestRead();
    } catch (err) {
      this.deps.logger.warn({ error: (err as Error).name }, 'pricing_stream:announce_failed');
    }
  }

  /** Never rejects. */
  async runTickOnce(): Promise<TickResult> {
    let result: TickResult;
    try {
      result = await this.tick();
    } catch (err) {
      if (err instanceof PairingChanged || err instanceof Stopped) return 'skipped';
      this.deps.logger.warn({ error: (err as Error).name }, 'pricing_stream:tick_failed');
      result = 'failed';
    }
    this.deps.logger.info({ outcome: result }, 'pricing_stream:tick');
    return result;
  }

  private async tick(): Promise<TickResult> {
    const scope = this.deps.currentScope();
    if (scope === null) return 'skipped';
    const token = await this.live(this.deps.readDeviceToken());
    if (token === null) return 'skipped';
    const tick: Tick = {
      token,
      store: this.deps.openStore(scope, () => this.live(this.deps.pause())),
    };
    for (let reads = 0; reads < MAX_MANIFEST_READS; reads += 1) {
      const result = await this.check(tick);
      if (result !== 'superseded') return result;
    }
    return 'unavailable';
  }

  private async check(tick: Tick): Promise<TickResult | 'superseded'> {
    const { store, token } = tick;
    const { applied, pollIntervalSeconds } = store.open();
    // The stored value also after a restart: a 304 does not repeat it.
    this.pollMs = pollIntervalSeconds * 1_000;
    const monoAtStartMs = this.deps.monotonicMs();
    const answer = await this.live(this.deps.client.manifest(token, applied?.etag ?? null));
    if (answer.kind === 'unavailable') return this.unavailable('manifest', answer.status);

    if (answer.kind === 'not_modified') {
      const serverMs = serverMsOf(answer.serverTime);
      if (serverMs === null) return this.unavailable('manifest', 304);
      this.manifestRead = true;
      return this.countCheck(store, this.trustedAt(serverMs, monoAtStartMs));
    }

    const manifest = usableManifest(answer.body, answer.etag);
    if (manifest === null) return this.unavailable('manifest', 200);
    const checkedAtMs = this.trustedAt(manifest.serverMs, monoAtStartMs);
    const { repairs } = this.deps.clock;
    this.pollMs = manifest.freshness.pollIntervalSeconds * 1_000;
    const { target } = manifest;
    const held = target !== null && isHeld(applied, target);
    // Kept before any download: a new setting must not wait for a list that may fail. Under `legacy`
    // no tag is sent, so every check brings the whole manifest and a switch is never missed.
    const etag = held && manifest.authority === 'pricing' ? answer.etag : null;
    store.saveManifest(manifest, etag);
    this.manifestRead = true;
    if (held) return this.countCheck(store, checkedAtMs);
    if (target === null || manifest.authority === 'legacy') return 'current';

    if (applied !== null && comparePairs(target.pair, applied.pair) < 0) {
      return this.fail(store, target.pair, 'downgrade');
    }
    return this.apply(tick, target, { etag: answer.etag, checkedAtMs }, repairs);
  }

  /** Set the clock from a server time. Null when that answer proves no trusted time. */
  private trustedAt(serverMs: ServerReading['serverMs'], monoAtStartMs: number): number | null {
    const { outcome } = this.deps.clock.observe(serverMs, monoAtStartMs, true);
    return outcome === 'replayed' ? null : this.deps.clock.read().lowerMs;
  }

  private countCheck(store: ProjectionStore, checkedAtMs: number | null): TickResult {
    if (checkedAtMs === null) return this.unavailable('clock', null);
    store.recordCheck(checkedAtMs);
    return 'current';
  }

  private async apply(
    tick: Tick,
    target: PricingTarget,
    manifest: { readonly etag: string | null; readonly checkedAtMs: number | null },
    /** The clock's repair count when `checkedAtMs` was taken. */
    repairs: number,
  ): Promise<TickResult | 'superseded'> {
    const { store } = tick;
    // Nothing can be applied without a trusted time, so nothing is downloaded either.
    if (this.deps.clock.read().lowerMs === null) return this.unavailable('clock', null);
    try {
      const failure = await this.download(tick, target);
      if (failure === 'superseded') return failure;
      if (failure !== null) return this.fail(store, target.pair, failure);
      // Repaired during the download: its check time came from the wrong clock, so read the manifest again.
      if (this.deps.clock.repairs !== repairs) return 'superseded';
      // Outside the promote: the clock saves its own marks, in its own transaction.
      const { state, lowerMs } = this.deps.clock.read();
      store.recordReceived(target.pair, state);
      if (lowerMs === null) return this.unavailable('clock', null);
      store.promote({ target, ...manifest, appliedAtMs: lowerMs, clockState: state });
    } catch (err) {
      if (err instanceof PairingChanged || err instanceof Stopped) throw err;
      this.deps.logger.warn({ error: (err as Error).name }, 'pricing_stream:storage_failed');
      return this.fail(store, target.pair, 'storage');
    }
    this.deps.logger.info({ ...target.pair, entries: target.entryCount }, 'pricing_stream:applied');
    // The list is live. What is left of the one before is also removed before the next download.
    await this.live(store.clearStaging());
    return 'applied';
  }

  /** Fetch every page into staging and verify the whole; null when the staged list is good. */
  private async download(
    { token, store }: Tick,
    target: PricingTarget,
  ): Promise<ApplyFailure | 'superseded' | null> {
    await this.live(store.clearStaging());
    const seen = new Set<string>();
    let pageToken: string | null = null;
    let entries = 0;
    do {
      const answer = await this.live(this.deps.client.snapshot(token, target.pair, pageToken));
      if (answer.kind === 'superseded') return 'superseded';
      if (answer.kind === 'unavailable') return 'transport';
      const page = parsePage(answer.body);
      if (page === null) return 'malformed';
      entries += page.entryCount;
      const fault = pageFault(page, target, entries);
      if (fault !== null) return fault;
      await this.live(store.stage(page.segments));
      pageToken = page.nextPageToken;
      // A page may be empty and not the last: its products have no price left in this list.
      if (pageToken !== null) {
        if (seen.has(pageToken) || seen.size >= MAX_PAGES) return 'page_inconsistent';
        seen.add(pageToken);
      }
    } while (pageToken !== null);
    return this.live(store.verify(target));
  }

  private fail(store: ProjectionStore, pair: PricingPair, code: ApplyFailure): TickResult {
    this.deps.logger.warn({ ...pair, code }, 'pricing_stream:apply_failed');
    store.recordFailure(pair, code, this.deps.clock.read());
    return 'failed';
  }

  private unavailable(step: 'manifest' | 'clock', status: number | null): TickResult {
    this.deps.logger.warn({ step, status }, 'pricing_stream:unavailable');
    return 'unavailable';
  }

  /** Await, then stop the tick when the driver was stopped meanwhile. */
  private async live<T>(work: Promise<T>): Promise<T> {
    const value = await work;
    if (this.stopped) throw new Stopped();
    return value;
  }
}
