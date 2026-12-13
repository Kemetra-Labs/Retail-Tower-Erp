### Changed
- RT-1711: the first worker provider cluster leaves `worker.module.ts`. The catalogue import retention sweep's
  providers (its processor factory, worker and scheduler) move to
  `apps/worker/src/catalog/catalog-import/import-retention.providers.ts`, and `WorkerModule` spreads
  `IMPORT_RETENTION_PROVIDERS` where they were registered.
  - `WorkerModule` is still the composition root, with no new Nest module or container.
  - Its 54 provider tokens and 29 export tokens are unchanged, and in the same order. A new spec pins both lists.
  - The pool, worker factory, queue name, schedule and SQL are unchanged.
  - `test/catalog-import/import-retention.providers.spec.ts` builds the cluster from `AuditDbPool` and
    `WORKER_FACTORY` alone, without booting any other cluster.
