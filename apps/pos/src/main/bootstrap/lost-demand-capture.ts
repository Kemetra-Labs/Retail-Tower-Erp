/**
 * RT-1836 — wires the lost-demand record: the cashier's explicit «طلبه عميل ولم يتوفر» action is queued in
 * `lost_demand_events` (migration 0076) and sent to Backend-Core `posCaptureLostDemand` in the background.
 *
 * Two halves (the RT-1490 unknown-item capture's shape):
 *   • the `lostDemand:record` handler: session-gated, the payload validated in full in main, queued locally
 *     at once (offline included), so the answer never waits on the network and no sale is touched;
 *   • a paired-only drain on the audit-sync loop (`scheduleAuditSync`: one drain at a time, every 30 s,
 *     bounded exponential backoff while offline or answered with a retryable status). It sends only with
 *     the current operator's envelope; with no operator signed in the rows wait. Its stop runs before the
 *     DB handle closes.
 *
 * Called from `registerCatalogue` with the same deps (RT-893: `index.ts` may not grow). Diagnostics are
 * counts and keys only (a refused row's key and status), never a token, barcode or description.
 */
import type { IpcMain } from 'electron';
import type { Logger } from 'pino';
import type { WorkerRegistry } from '../app/bootstrap-workers.js';
import type { PairedWorkers } from '../app/paired-workers.js';
import { AUDIT_SYNC_BACKOFF_POLICY, scheduleAuditSync } from '../audit/schedule-audit-sync.js';
import type { DatabaseHandle } from '../db/client.js';
import type { FetchLike } from '../http/transport.js';
import { registerLostDemandHandlers } from '../ipc/lost-demand.js';
import { createLostDemandClient } from '../lost-demand/event-client.js';
import { drainLostDemand, type LostDemandDrainOutcome } from '../lost-demand/event-drain.js';
import { createLostDemandRecorder } from '../lost-demand/event-recorder.js';
import { bindLostDemandStore } from '../lost-demand/event-store.js';
import type { JwtHolder } from '../operator/jwt-holder.js';
import { createSaleSyncTokenReader } from '../operator/sale-sync-token.js';
import type { SessionManager } from '../operator/session-manager.js';
import type { PairingStore } from '../pairing/store.js';
import { uuidv7 } from '../returns/uuidv7.js';
import { resolveApiBaseUrl } from './env.js';

/** The drain cadence when the queue is healthy. */
export const LOST_DEMAND_CAPTURE_INTERVAL_MS = 30_000;

export interface LostDemandCaptureDeps {
  readonly guardedIpcMain: Pick<IpcMain, 'handle'>;
  readonly db: DatabaseHandle;
  /** The shared `backendFetch` (request id, build identity, status observer). */
  readonly backendFetch: FetchLike;
  readonly pairingStore: Pick<PairingStore, 'getStatus' | 'getCurrentTerminalId'>;
  readonly pairedWorkersLatch: Pick<PairedWorkers, 'register'>;
  readonly operatorSessionManager: Pick<SessionManager, 'getCurrent'>;
  /** The pos_operator envelope holder (the route's credential, not the device token). */
  readonly operatorEnvelopeHolder: Pick<JwtHolder, 'get'>;
  readonly workerRegistry: Pick<WorkerRegistry, 'register'>;
  readonly mainLogger: Pick<Logger, 'info' | 'warn' | 'error'>;
  /** Test seam; defaults to `resolveApiBaseUrl()` when the drain starts. */
  readonly baseUrl?: string;
  /** Test seams. */
  readonly now?: () => Date;
  readonly mintId?: () => string;
}

export function registerLostDemandCapture(deps: LostDemandCaptureDeps): void {
  const { mainLogger, pairingStore } = deps;
  const store = bindLostDemandStore(deps.db);
  const now = deps.now ?? (() => new Date());

  const record = createLostDemandRecorder({
    store,
    scope: async () => {
      const status = await pairingStore.getStatus();
      if (status.kind !== 'paired') return null;
      return {
        tenantId: status.tenant_id,
        branchId: status.branch_id,
        terminalId: status.terminal_id,
      };
    },
    now,
    mintId: deps.mintId ?? (() => uuidv7()),
    onError: (err) => {
      mainLogger.warn(
        { error: err instanceof Error ? err.name : 'unknown' },
        'lost_demand:enqueue_failed',
      );
    },
  });
  registerLostDemandHandlers(deps.guardedIpcMain as IpcMain, {
    record,
    hasSession: () => deps.operatorSessionManager.getCurrent() !== null,
  });

  deps.pairedWorkersLatch.register('lost-demand capture', (terminal) => {
    let stopped = false;
    const client = createLostDemandClient({
      baseUrl: deps.baseUrl ?? resolveApiBaseUrl(),
      fetch: deps.backendFetch,
    });
    const getEnvelope = createSaleSyncTokenReader(
      deps.operatorSessionManager,
      deps.operatorEnvelopeHolder,
    );

    const flush = async (): Promise<LostDemandDrainOutcome> => {
      try {
        const outcome = await drainLostDemand({
          store,
          client,
          scope: () => {
            const terminalId = pairingStore.getCurrentTerminalId();
            return terminalId === null
              ? null
              : { tenantId: terminal.tenant_id, branchId: terminal.branch_id, terminalId };
          },
          getEnvelope,
          now,
          isStopped: () => stopped,
          backoff: AUDIT_SYNC_BACKOFF_POLICY,
          onRefused: (clientEventId, status) => {
            mainLogger.warn({ client_event_id: clientEventId, status }, 'lost_demand:refused');
          },
        });
        if (outcome.kind === 'progress' || outcome.kind === 'retry') {
          mainLogger.info({ outcome: outcome.kind }, 'lost_demand:drained');
        }
        return outcome;
      } catch (err: unknown) {
        mainLogger.error({ err }, 'lost_demand:drain_unexpected');
        return { kind: 'undelivered' };
      }
    };

    const stop = scheduleAuditSync({
      flush,
      latchStopped: () => {
        stopped = true;
      },
      intervalMs: LOST_DEMAND_CAPTURE_INTERVAL_MS,
      backoff: AUDIT_SYNC_BACKOFF_POLICY,
      logger: mainLogger,
    });
    deps.workerRegistry.register('lost-demand capture interval', stop);
    mainLogger.info({ terminal_id: terminal.terminal_id }, 'lost_demand:started');
  });
}
