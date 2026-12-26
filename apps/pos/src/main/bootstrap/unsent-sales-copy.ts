import type { Logger } from 'pino';

import type { DatabaseHandle } from '../db/client.js';
import { backupsDirFor } from '../db/pre-migration-snapshot.js';
import { bindOnlineBackup, createUnsentSalesCopier } from '../db/unsent-sales-copy.js';

export const UNSENT_COPY_INTERVAL_MS = 60_000;

/** What the registration closes over from the composition root. */
interface UnsentSalesCopyDeps {
  db: DatabaseHandle;
  app: { getPath(name: 'userData'): string };
  workerRegistry: { register(name: string, stop: () => void): void };
  mainLogger: Logger;
}

/**
 * RTV-158 — keep a copy of the database while sales are unsent. Runs at start
 * and every minute, paired or not (a revoked or re-paired till still holds its
 * earlier unsent sales). Stopped before the database closes.
 */
export function registerUnsentSalesCopy(deps: UnsentSalesCopyDeps): void {
  const copier = createUnsentSalesCopier({
    db: deps.db,
    backup: bindOnlineBackup(deps.db),
    backupsDir: backupsDirFor(deps.app.getPath('userData')),
    now: () => new Date(),
    logger: deps.mainLogger,
  });
  const tick = (): void => {
    void copier.run();
  };
  const timer = setInterval(tick, UNSENT_COPY_INTERVAL_MS);
  deps.workerRegistry.register('unsent sales copy tick', () => {
    clearInterval(timer);
    copier.stop();
  });
  setImmediate(tick);
}
