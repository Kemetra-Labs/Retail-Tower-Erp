/**
 * RT-1711 — the ERP provisioning sweep's Nest providers (RT-1358), kept next to the code they build.
 * `WorkerModule` stays the composition root and spreads `PROVISIONING_SWEEP_PROVIDERS` where the sweep was
 * registered, so the tokens, the single instances and their order are the same as before.
 *
 * A repeatable job (default every minute): reclaims expired leases and finishes or fails the requests waiting
 * for their first heartbeat.
 *
 * Needs from the root: `AuditDbPool` (the shared pool; no second pool) and the email module's `WORKER_FACTORY`
 * (the worker injects it). Nothing else, so the cluster can be built and tested on its own
 * (`test/erp-provisioning/provisioning-sweep.providers.spec.ts`).
 */
import type { Provider } from "@nestjs/common";

import { AuditDbPool } from "../common/audit-db-pool";
import { poolOrNoOp } from "../observability/pool-or-noop";
import { resolveHeartbeatTimeoutMs } from "./provisioning-sweep.config";
import { NoOpProvisioningSweepRunner, PgProvisioningSweepRunner, ProvisioningSweepProcessor } from "./provisioning-sweep.processor";
import { ProvisioningSweepScheduler } from "./provisioning-sweep.scheduler";
import { ProvisioningSweepWorker } from "./provisioning-sweep.worker";

/**
 * Factory for the `ProvisioningSweepProcessor` provider (RT-1358). Reuses the
 * shared `AuditDbPool` wrapper (no second pool); the no-DB path sweeps nothing.
 */
export function provisioningSweepProcessorProviderFactory(wrapper: AuditDbPool): ProvisioningSweepProcessor {
  const runner = poolOrNoOp(
    wrapper.pool,
    () => new NoOpProvisioningSweepRunner(),
    (pool) => new PgProvisioningSweepRunner(pool),
  );
  return new ProvisioningSweepProcessor(runner, resolveHeartbeatTimeoutMs());
}

/** The sweep's processor, BullMQ worker and scheduler, in their registration order. */
export const PROVISIONING_SWEEP_PROVIDERS: readonly Provider[] = [
  {
    provide: ProvisioningSweepProcessor,
    useFactory: provisioningSweepProcessorProviderFactory,
    inject: [AuditDbPool],
  },
  ProvisioningSweepWorker,
  ProvisioningSweepScheduler,
];
