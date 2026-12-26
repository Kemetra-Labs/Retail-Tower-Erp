/**
 * RTV-166 — keeps the till's copy of its store's receipt details current.
 *
 * `refresh` is one conditional device read. It only ever replaces the copy with
 * a full set of details: a failed, unreachable, unauthorized or off-contract
 * answer, and `details: null` (none saved for the store), all leave the copy as
 * it is. It is single-flight and never throws. An answer that arrives after the
 * pairing changed, or after `stop`, is dropped.
 */
import { readForStore, type StoreScope } from '../store-read/store-scope.js';
import type { DetailsCache } from './details-cache.js';
import type { DetailsClient } from './details-client.js';

export type DetailsRefreshResult = 'updated' | 'unchanged' | 'none' | 'skipped' | 'failed';

export interface DetailsService {
  refresh(): Promise<DetailsRefreshResult>;
  /** Latches the service: no further read, and an answer in flight is dropped. */
  stop(): void;
}

export interface DetailsServiceDeps {
  client: DetailsClient;
  cache: DetailsCache;
  /** The sendable device token; null unless paired and not revoked. */
  readDeviceToken: () => Promise<string | null>;
  /** The current pairing's tenant and branch; null while unpaired. */
  getScope: () => Promise<StoreScope | null>;
  /** Canonical ISO-8601 UTC instant. */
  now: () => string;
}

export function createDetailsService(deps: DetailsServiceDeps): DetailsService {
  let stopped = false;
  let inFlight: Promise<DetailsRefreshResult> | null = null;

  /** `stop` may run while a read is in flight, so this is read again after each await. */
  const isStopped = (): boolean => stopped;

  async function run(): Promise<DetailsRefreshResult> {
    const answered = await readForStore(deps, isStopped, (scope, token) =>
      deps.client.read(token, deps.cache.read(scope)?.etag ?? null),
    );
    if (answered === null) return 'skipped';
    const { scope, outcome } = answered;
    if (outcome.kind === 'not_modified') return 'unchanged';
    if (outcome.kind !== 'ok') return 'failed';
    if (outcome.details === null) return 'none';
    deps.cache.write(scope, {
      details: outcome.details,
      etag: outcome.etag,
      fetchedAt: deps.now(),
    });
    return 'updated';
  }

  return {
    refresh() {
      inFlight ??= run()
        .catch((): DetailsRefreshResult => 'failed')
        .finally(() => {
          inFlight = null;
        });
      return inFlight;
    },

    stop() {
      stopped = true;
    },
  };
}
