import type { Logger } from 'pino';
import type { WorkerRegistry } from '../app/bootstrap-workers.js';
import type { DatabaseHandle } from '../db/client.js';
import type { SafeStorageLike } from '../secrets/safe-storage.js';
import { bindTrustedClockStore, trustedClock } from '../trusted-clock/runtime.js';
import { createSealedClockStore } from '../trusted-clock/sealed-store.js';

/** Spec 043 §4.1: also the longest stretch in which a wall clock set back can go unnoticed. */
const READ_INTERVAL_MS = 60_000;

export interface TrustedClockWiringDeps {
  readonly db: DatabaseHandle;
  readonly safeStorage: SafeStorageLike;
  /** Electron `powerMonitor`. */
  readonly powerMonitor: {
    on(event: 'resume', listener: () => void): unknown;
    removeListener(event: 'resume', listener: () => void): unknown;
  };
  readonly workerRegistry: Pick<WorkerRegistry, 'register'>;
  readonly mainLogger: Pick<Logger, 'warn'>;
}

/**
 * RTV-20 B4 (spec 043 §4) — keeps the trusted clock across restarts: binds its sealed store, drops the
 * anchor when the OS resumes from sleep, and reads the clock now and once a minute.
 *
 * It runs whether or not the till is paired, and sends nothing. A failure here never stops the till: the
 * clock then has no trusted time, which offers and today's prices do not use.
 */
export function registerTrustedClock(deps: TrustedClockWiringDeps): void {
  const { powerMonitor } = deps;
  try {
    const onResume = (): void => {
      trustedClock.resumed();
    };
    powerMonitor.on('resume', onResume);
    const timer = setInterval(() => {
      trustedClock.read();
    }, READ_INTERVAL_MS);
    deps.workerRegistry.register('trusted clock read', () => {
      clearInterval(timer);
      powerMonitor.removeListener('resume', onResume);
      // The last instant this run can vouch for, while the database is still open.
      trustedClock.read();
    });
    // Bound last: without the resume event and the reads above, a trusted time could be a wrong one.
    bindTrustedClockStore(
      createSealedClockStore({
        db: deps.db,
        safeStorage: deps.safeStorage,
        now: () => new Date(),
        logger: deps.mainLogger,
      }),
    );
    trustedClock.read();
  } catch (err) {
    deps.mainLogger.warn({ error: (err as Error).name }, 'trusted_clock:start_failed');
  }
}
