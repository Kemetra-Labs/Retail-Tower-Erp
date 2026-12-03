/**
 * RT-454 S2 — the till's inventory safety state, kept from the safety feed
 * (`inventory/inventory-safety-feed.yaml` 1.1.0-draft).
 *
 * It holds, for the current pairing only: the tenant's active tracking holds, the Inventory Safety
 * Revision they were read at, the tenant's Safety TTL and whether tracked selling is in effect
 * (`tracked_selling_enabled`). It is the gate the lot picker and the Tracked Line Validation read: the
 * tracked-lines contract says the POS MUST NOT call `posListTrackedLots` or `posValidateTrackedLine`
 * while the feed says tracked selling is off.
 *
 * Rules it enforces (contract "SYNC"):
 *   • fail closed: until a sync under the current pairing has succeeded, tracked selling reads as off;
 *   • a snapshot REPLACES the hold set: snapshot pages, then deltas until `has_more` is false, are built
 *     into a new set while the old one stays in force, and swapped in only at the end;
 *   • every snapshot page must answer the revision of the first page, and every delta must start where the
 *     last one ended and never go backwards; anything else fails the sync and keeps the old state;
 *   • a delta `snapshot_required` (409) starts again from a snapshot;
 *   • the state belongs to one pairing (`tenant|branch|paired_at`); a re-pair or store change drops it,
 *     and a sync whose pairing changed while it ran writes nothing;
 *   • the safety data is stale once the last successful sync is older than the tenant's Safety TTL.
 *
 * Memory only, on purpose: there is no local table (no migration), and a restart re-reads the feed before
 * tracked selling can be used again. Concurrent syncs share one run. Never throws.
 */

import type { SafetyFeedClient, SafetyHold } from './safety-feed-client.js';

/** The pairing the state is read under (from the pairing store, never from the renderer). */
export interface SafetyScope {
  readonly tenantId: string;
  readonly branchId: string;
  readonly pairedAt: number;
}

type SafetySyncOutcome =
  | 'synced'
  | 'unpaired'
  | 'unauthorized'
  | 'failed'
  | 'unreachable'
  | 'scope_changed';

interface SafetyView {
  /** True only after a successful sync under the current pairing that said tracked selling is on. */
  readonly trackedSellingEnabled: boolean;
  /** True when never synced under this pairing, or when the last sync is older than the Safety TTL. */
  readonly stale: boolean;
  /** The Inventory Safety Revision of the last successful sync; null before one. */
  readonly revision: number | null;
  /** The time of the last successful sync (ISO); null before one. */
  readonly syncedAt: string | null;
}

export interface SafetyFeedService {
  sync(): Promise<SafetySyncOutcome>;
  view(): Promise<SafetyView>;
  /** The active holds on one tracking identity under the current pairing (empty before a sync). */
  holdsOn(trackingIdentityId: string): Promise<readonly SafetyHold[]>;
  /** Starts the first sync and the schedule; returns the stop function. */
  start(): () => void;
}

export interface SafetyFeedServiceDeps {
  readonly client: SafetyFeedClient;
  /** The current pairing, or null when unpaired. */
  readonly readScope: () => Promise<SafetyScope | null>;
  readonly now: () => Date;
  readonly onError?: (error: unknown) => void;
}

interface SafetyState {
  readonly scopeKey: string;
  readonly revision: number;
  readonly holds: ReadonlyMap<string, SafetyHold>;
  /** The same holds by tracking identity, built once when the state is swapped in. */
  readonly holdsByIdentity: ReadonlyMap<string, readonly SafetyHold[]>;
  readonly ttlSeconds: number;
  readonly trackedSellingEnabled: boolean;
  readonly syncedAtMs: number;
}

interface Pulled {
  readonly revision: number;
  readonly holds: Map<string, SafetyHold>;
  readonly ttlSeconds: number;
  readonly trackedSellingEnabled: boolean;
}

type PullResult =
  | { readonly ok: true; readonly pulled: Pulled }
  | { readonly ok: false; readonly outcome: SafetySyncOutcome | 'snapshot_required' };

/** A server that never ends a page chain fails closed instead of looping forever. */
const MAX_CALLS = 10_000;
const FAILED: PullResult = { ok: false, outcome: 'failed' };
/** The contract default and ceiling, used to schedule before the first answer. */
const DEFAULT_TTL_SECONDS = 900;
/** Sync three times per TTL, so one or two failed calls still leave the data fresh. */
const SYNCS_PER_TTL = 3;
const RETRY_AFTER_FAILURE_MS = 30_000;

const NOT_SYNCED: SafetyView = {
  trackedSellingEnabled: false,
  stale: true,
  revision: null,
  syncedAt: null,
};

function scopeKeyOf(scope: SafetyScope): string {
  return `${scope.tenantId}|${scope.branchId}|${String(scope.pairedAt)}`;
}

function indexByIdentity(
  holds: ReadonlyMap<string, SafetyHold>,
): Map<string, readonly SafetyHold[]> {
  const index = new Map<string, SafetyHold[]>();
  for (const hold of holds.values()) {
    const list = index.get(hold.trackingIdentityId);
    if (list === undefined) index.set(hold.trackingIdentityId, [hold]);
    else list.push(hold);
  }
  return index;
}

function applyDelta(
  holds: Map<string, SafetyHold>,
  upserts: readonly SafetyHold[],
  removals: readonly string[],
): void {
  for (const holdId of removals) holds.delete(holdId);
  for (const hold of upserts) holds.set(hold.holdId, hold);
}

/** The deltas after `since`, applied onto `holds` until `has_more` is false. */
async function pullDeltas(
  client: SafetyFeedClient,
  branchId: string,
  since: number,
  holds: Map<string, SafetyHold>,
): Promise<PullResult> {
  let revision = since;
  for (let calls = 0; calls < MAX_CALLS; calls += 1) {
    const result = await client.fetchDeltas(branchId, revision);
    if (result.kind !== 'ok') return { ok: false, outcome: result.kind };
    const { page } = result;
    if (page.fromRevision !== revision || page.revision < revision) return FAILED;
    applyDelta(holds, page.upserts, page.removals);
    revision = page.revision;
    if (!page.hasMore) {
      return {
        ok: true,
        pulled: {
          revision,
          holds,
          ttlSeconds: page.safetyTtlSeconds,
          trackedSellingEnabled: page.trackedSellingEnabled,
        },
      };
    }
  }
  return FAILED;
}

/** A full re-baseline: every snapshot page at one revision, then the deltas after it. */
async function pullSnapshot(client: SafetyFeedClient, branchId: string): Promise<PullResult> {
  const holds = new Map<string, SafetyHold>();
  let revision: number | null = null;
  let pageToken: string | null = null;
  for (let calls = 0; calls < MAX_CALLS; calls += 1) {
    const result = await client.fetchSnapshotPage(branchId, pageToken);
    if (result.kind !== 'ok') return { ok: false, outcome: result.kind };
    const { page } = result;
    if (revision !== null && page.revision !== revision) return FAILED;
    revision = page.revision;
    for (const hold of page.holds) holds.set(hold.holdId, hold);
    if (page.nextPageToken === null) return pullDeltas(client, branchId, revision, holds);
    pageToken = page.nextPageToken;
  }
  return FAILED;
}

export function createSafetyFeedService(deps: SafetyFeedServiceDeps): SafetyFeedService {
  const { client } = deps;
  let state: SafetyState | null = null;
  let inFlight: Promise<SafetySyncOutcome> | null = null;

  /** The state when it belongs to `scope`; any other state is dropped. */
  function stateUnder(scope: SafetyScope | null): SafetyState | null {
    if (state === null) return null;
    if (scope === null || state.scopeKey !== scopeKeyOf(scope)) {
      state = null;
      return null;
    }
    return state;
  }

  async function pull(scope: SafetyScope, current: SafetyState | null): Promise<PullResult> {
    if (current !== null) {
      const incremental = await pullDeltas(
        client,
        scope.branchId,
        current.revision,
        new Map(current.holds),
      );
      if (incremental.ok || incremental.outcome !== 'snapshot_required') return incremental;
    }
    return pullSnapshot(client, scope.branchId);
  }

  async function runSync(): Promise<SafetySyncOutcome> {
    const scope = await deps.readScope();
    if (scope === null) {
      state = null;
      return 'unpaired';
    }
    const result = await pull(scope, stateUnder(scope));
    if (!result.ok) {
      // A second 409 straight after a fresh snapshot is a server fault, not a loop.
      return result.outcome === 'snapshot_required' ? 'failed' : result.outcome;
    }
    // The pairing may have changed while the pages were read: never keep data for another pairing.
    const after = await deps.readScope();
    if (after === null || scopeKeyOf(after) !== scopeKeyOf(scope)) {
      state = null;
      return 'scope_changed';
    }
    const { pulled } = result;
    state = {
      scopeKey: scopeKeyOf(scope),
      revision: pulled.revision,
      holds: pulled.holds,
      holdsByIdentity: indexByIdentity(pulled.holds),
      ttlSeconds: pulled.ttlSeconds,
      trackedSellingEnabled: pulled.trackedSellingEnabled,
      syncedAtMs: deps.now().getTime(),
    };
    return 'synced';
  }

  function sync(): Promise<SafetySyncOutcome> {
    inFlight ??= runSync()
      .catch((error: unknown): SafetySyncOutcome => {
        deps.onError?.(error);
        return 'failed';
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  async function view(): Promise<SafetyView> {
    const current = stateUnder(await deps.readScope());
    if (current === null) return NOT_SYNCED;
    const age = deps.now().getTime() - current.syncedAtMs;
    return {
      trackedSellingEnabled: current.trackedSellingEnabled,
      stale: age > current.ttlSeconds * 1000,
      revision: current.revision,
      syncedAt: new Date(current.syncedAtMs).toISOString(),
    };
  }

  function nextDelayMs(outcome: SafetySyncOutcome): number {
    const ttlSeconds = state?.ttlSeconds ?? DEFAULT_TTL_SECONDS;
    const regular = Math.floor((ttlSeconds * 1000) / SYNCS_PER_TTL);
    return outcome === 'synced' ? regular : Math.min(regular, RETRY_AFTER_FAILURE_MS);
  }

  return {
    sync,
    view,
    async holdsOn(trackingIdentityId) {
      const current = stateUnder(await deps.readScope());
      if (current === null) return [];
      return current.holdsByIdentity.get(trackingIdentityId) ?? [];
    },
    start() {
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const tick = (): void => {
        void sync().then((outcome) => {
          if (stopped) return;
          timer = setTimeout(tick, nextDelayMs(outcome));
          timer.unref();
        });
      };
      tick();
      return () => {
        stopped = true;
        if (timer !== null) clearTimeout(timer);
      };
    },
  };
}
