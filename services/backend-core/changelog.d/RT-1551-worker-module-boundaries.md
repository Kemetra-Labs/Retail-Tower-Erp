### Changed
- RT-1551: the worker's module-boundaries baseline has no `apps/worker/src` line left, and the worker has no module
  import cycle. No behaviour, SQL text, queue, job, DI token, route, contract or migration change.
  - Moved with `git mv` under their owning modules: `erpnext-posting`, `erpnext-reconciliation` and
    `erpnext-product-reconciliation` to `worker/src/erp-sync/`, and `catalog-import` to `worker/src/catalog/`.
  - Other modules are imported through their `index.ts` port: the `email` worker factory, the `erp-sync` stock-run
    job name, and the new `audit` system event insert (`insertTenantSystemAuditEvent`, the import retention's
    expiry audit row, same statement).
  - `isFinalOutboxAttempt` moves to `common/outbox-attempts.ts`, so the posting consumer no longer imports the
    outbox drainer.
  - New worker ports name other modules' tables for the statements that must stay one statement:
    - relation fragments from `sales`, `catalog`, `inventory`, `settlement`, `tenants`, `stores` and `outbox`;
    - the not-deleted and active tenant id reads (`listLiveTenantIds`, `listActiveTenantIds`), which run on the
      caller's client.
    Every use outside the owner is listed in the SQL fragment inventory, and
    `test/module-ports/worker-sql-fragments.unit.spec.ts` pins their text.
  - The sale re-drive sweep's posting-intent half (it reads the ERP posting rows and the outbox) moves verbatim to
    `erp-sync/erpnext-posting/posting-intent-redrive.repository.ts`, and the composition root hands it to
    `PgSaleRedriveRepository`. ERP sync imports sales; sales no longer imports ERP sync.
  - The Sentry failed-job listener's job-name list moves to the composition root (`declared-job-names.ts`) and is
    passed in. `observability` imported every module that imported its metrics; that was the hub of the 20 worker
    import-cycle edges, which are all gone (module cycle baseline 58 to 38).
  - `graph.yaml`'s posting-sync tier names the moved worker paths (path rename only).
