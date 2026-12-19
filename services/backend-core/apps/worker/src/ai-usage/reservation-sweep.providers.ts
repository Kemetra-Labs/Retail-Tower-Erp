/**
 * RT-1711 — the AI usage reservation sweep's Nest providers (RT-664, T17), kept next to the code they build.
 * `WorkerModule` stays the composition root and spreads `RESERVATION_SWEEP_PROVIDERS` where the sweep was
 * registered, so the tokens, the single instances and their order are the same as before.
 *
 * A repeatable job (default every 5 minutes) that releases every tenant's AI usage reservations still open past
 * their TTL (a crash between reserve and commit), never charged.
 *
 * Needs from the root: `AuditDbPool` (the shared pool; no second pool) and the email module's `WORKER_FACTORY`
 * (the worker injects it). Nothing else, so the cluster can be built and tested on its own
 * (`test/ai-usage/reservation-sweep.providers.spec.ts`).
 */
import type { Provider } from "@nestjs/common";

import { AuditDbPool } from "../common/audit-db-pool";
import { poolOrNoOp } from "../observability/pool-or-noop";
import { resolveReservationSweepLookbackSeconds } from "./reservation-sweep.config";
import { ReservationSweepProcessor } from "./reservation-sweep.processor";
import { NoOpReservationSweepRepository, PgReservationSweepRepository } from "./reservation-sweep.repository";
import { ReservationSweepScheduler } from "./reservation-sweep.scheduler";
import { ReservationSweepWorker } from "./reservation-sweep.worker";

/**
 * Factory for the `ReservationSweepProcessor` provider (RT-664, T17).
 *
 * Reuses the shared `AuditDbPool` wrapper (no second pool). On the no-DB path
 * the NoOp repository lists no tenants, so a sweep is an empty pass.
 */
export function reservationSweepProcessorProviderFactory(wrapper: AuditDbPool): ReservationSweepProcessor {
  const repo = poolOrNoOp(
    wrapper.pool,
    () => new NoOpReservationSweepRepository(),
    (pool) => new PgReservationSweepRepository(pool),
  );
  return new ReservationSweepProcessor(repo, { lookbackSeconds: resolveReservationSweepLookbackSeconds() });
}

/** The sweep's processor, BullMQ worker and scheduler, in their registration order. */
export const RESERVATION_SWEEP_PROVIDERS: readonly Provider[] = [
  {
    provide: ReservationSweepProcessor,
    useFactory: reservationSweepProcessorProviderFactory,
    inject: [AuditDbPool],
  },
  ReservationSweepWorker,
  ReservationSweepScheduler,
];
