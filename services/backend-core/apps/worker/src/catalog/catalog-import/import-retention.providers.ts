/**
 * RT-1711 — the catalogue import expiry and retention sweep's Nest providers (RT-1503, spec 049 S2), kept next to
 * the code they build. `WorkerModule` stays the composition root and spreads `IMPORT_RETENTION_PROVIDERS` where the
 * sweep was registered, so the tokens, the single instances and their order are the same as before.
 *
 * A repeatable job (default hourly): expires open draft / validated import batches past expires_at (with their
 * audit row) and purges the rows of closed batches past their OD-6 window, keeping the header.
 *
 * Needs from the root: `AuditDbPool` (the shared pool; no second pool) and the email module's `WORKER_FACTORY`
 * (the worker injects it). Nothing else, so the cluster can be built and tested on its own
 * (`test/catalog-import/import-retention.providers.spec.ts`).
 */
import type { Provider } from "@nestjs/common";

import { AuditDbPool } from "../../common/audit-db-pool";
import { poolOrNoOp } from "../../observability/pool-or-noop";
import { ImportRetentionProcessor } from "./import-retention.processor";
import { NoOpImportRetentionRepository, PgImportRetentionRepository } from "./import-retention.repository";
import { ImportRetentionScheduler } from "./import-retention.scheduler";
import { ImportRetentionWorker } from "./import-retention.worker";

/**
 * Factory for the `ImportRetentionProcessor` provider (RT-1503, spec 049 S2).
 *
 * Reuses the shared `AuditDbPool` wrapper (no second pool). On the no-DB path
 * the NoOp repository lists no tenants, so a run is an empty pass.
 */
export function importRetentionProcessorProviderFactory(wrapper: AuditDbPool): ImportRetentionProcessor {
  const repo = poolOrNoOp(
    wrapper.pool,
    () => new NoOpImportRetentionRepository(),
    (pool) => new PgImportRetentionRepository(pool),
  );
  return new ImportRetentionProcessor(repo);
}

/** The sweep's processor, BullMQ worker and scheduler, in their registration order. */
export const IMPORT_RETENTION_PROVIDERS: readonly Provider[] = [
  {
    provide: ImportRetentionProcessor,
    useFactory: importRetentionProcessorProviderFactory,
    inject: [AuditDbPool],
  },
  ImportRetentionWorker,
  ImportRetentionScheduler,
];
