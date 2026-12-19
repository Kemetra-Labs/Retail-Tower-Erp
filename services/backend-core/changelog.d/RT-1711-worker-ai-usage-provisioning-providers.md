### Changed
- RT-1711: two more worker provider clusters leave `worker.module.ts`. The AI usage reservation sweep's providers
  move to `apps/worker/src/ai-usage/reservation-sweep.providers.ts` and the ERP provisioning sweep's to
  `apps/worker/src/erp-provisioning/provisioning-sweep.providers.ts`; `WorkerModule` spreads
  `RESERVATION_SWEEP_PROVIDERS` and `PROVISIONING_SWEEP_PROVIDERS` where they were registered.
  - `WorkerModule` is still the composition root. Its 54 provider and 29 export tokens are unchanged and in the
    same order (pinned by the existing composition-root spec).
  - The pool, worker factory, queue names, schedules, configuration and SQL are unchanged.
  - `test/worker-provider-clusters.spec.ts` builds each cluster from `AuditDbPool` and `WORKER_FACTORY` alone.
