/**
 * The dependencies every `pos_operator` capture outbox bootstrap shares (RT-1490 unknown items,
 * RT-1836 lost demand): the queue's DB, the shared Backend-Core fetch, the paired-workers latch, the
 * operator session and envelope, the worker registry and the logger.
 */
import type { Logger } from 'pino';
import type { WorkerRegistry } from '../app/bootstrap-workers.js';
import type { PairedWorkers } from '../app/paired-workers.js';
import type { DatabaseHandle } from '../db/client.js';
import type { FetchLike } from '../http/transport.js';
import type { JwtHolder } from '../operator/jwt-holder.js';
import type { SessionManager } from '../operator/session-manager.js';

export interface OperatorOutboxBootstrapDeps {
  readonly db: DatabaseHandle;
  /** The shared `backendFetch` (request id, build identity, status observer). */
  readonly backendFetch: FetchLike;
  readonly pairedWorkersLatch: Pick<PairedWorkers, 'register'>;
  readonly operatorSessionManager: Pick<SessionManager, 'getCurrent'>;
  /** The pos_operator envelope holder (the route's credential, not the device token). */
  readonly operatorEnvelopeHolder: Pick<JwtHolder, 'get'>;
  readonly workerRegistry: Pick<WorkerRegistry, 'register'>;
  readonly mainLogger: Pick<Logger, 'info' | 'warn' | 'error'>;
  /** Test seam; defaults to `resolveApiBaseUrl()` when the drain starts. */
  readonly baseUrl?: string;
}
