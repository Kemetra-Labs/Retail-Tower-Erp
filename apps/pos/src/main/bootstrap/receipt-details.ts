import type { WorkerRegistry } from '../app/bootstrap-workers.js';
import type { PairedWorkers } from '../app/paired-workers.js';
import type { DatabaseHandle } from '../db/client.js';
import type { SessionManager } from '../operator/session-manager.js';
import { readStoreScope } from '../store-read/store-scope.js';
import type { PairingStore } from '../pairing/store.js';
import { createDetailsCache } from '../receipt-details/details-cache.js';
import { createDetailsClient } from '../receipt-details/details-client.js';
import {
  createDetailsService,
  type DetailsRefreshResult,
} from '../receipt-details/details-service.js';

/** Hourly, like the branding and catalogue read-downs. */
export const RECEIPT_DETAILS_TICK_INTERVAL_MS = 60 * 60 * 1_000;

export interface ReceiptDetailsDeps {
  db: DatabaseHandle;
  /** The pairing store: the tenant and branch of every read. */
  pairingStore: Pick<PairingStore, 'getStatus'>;
  pairedWorkersLatch: Pick<PairedWorkers, 'register'>;
  workerRegistry: Pick<WorkerRegistry, 'register'>;
  /** Each new operator session triggers a read. */
  operatorSessionManager: Pick<SessionManager, 'onStarted'>;
  mainLogger: {
    info(payload: Record<string, unknown>, message: string): void;
    warn(payload: Record<string, unknown>, message: string): void;
  };
  backendFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  /** The one reader of the device token for sending (null unless paired, not revoked). */
  readSendableDeviceToken: () => Promise<string | null>;
  apiBaseUrl: string;
  now: () => string;
}

/**
 * RTV-166 — the store's receipt details read-down: when the paired worker starts
 * (after pairing and at every boot), hourly, and at each new operator session. A
 * failed read keeps the local copy. Sales read that copy; nothing here blocks a
 * sale. Like branding, the fetch is not observed by the RT-215 revocation detector.
 */
export function registerReceiptDetails(deps: ReceiptDetailsDeps): void {
  const service = createDetailsService({
    client: createDetailsClient({ baseUrl: deps.apiBaseUrl, fetch: deps.backendFetch }),
    cache: createDetailsCache(deps.db),
    readDeviceToken: deps.readSendableDeviceToken,
    getScope: () => readStoreScope(deps.pairingStore),
    now: deps.now,
  });

  /** One read, its closed-set result logged (no ids, no values). */
  async function refresh(): Promise<void> {
    const result: DetailsRefreshResult = await service.refresh();
    if (result === 'failed') deps.mainLogger.warn({ result }, 'receipt_details:refresh');
    else deps.mainLogger.info({ result }, 'receipt_details:refresh');
  }

  deps.pairedWorkersLatch.register('receipt details read', () => {
    void refresh();
    const timer = setInterval(() => {
      void refresh();
    }, RECEIPT_DETAILS_TICK_INTERVAL_MS);
    deps.workerRegistry.register('receipt details read', () => {
      clearInterval(timer);
      service.stop();
    });
  });
  deps.operatorSessionManager.onStarted(() => {
    void refresh();
  });
}
