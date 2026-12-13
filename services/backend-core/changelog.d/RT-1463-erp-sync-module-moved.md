### Changed
- RT-1463 (PR 3b of the catalog split): the ERP sync code moves out of `catalog/` into its own module,
  `apps/api/src/erp-sync/`, with no behaviour, route, operation id, DI token or SQL change.
  - Moved with `git mv`: `books-cutover` (its store), `erpnext-bin-view`, `erpnext-item-map`, `erpnext-posting`,
    `erpnext-product-reconciliation`, `erpnext-reconciliation`, `erpnext-stock-import`, `erpnext-sync-ops` and
    `erpnext-warehouse-map`. Tests stay where they are; only their import paths change.
  - `module-map.json` gives the new `erp-sync` module the `books_cutover_*`, `erp_stock_import_*`, `erpnext_*` and
    `inventory_anchor*` tables. The module-boundaries baseline keys are renamed to the new paths, not added.
  - `erp-sync/index.ts` is the module's public surface. Purchasing, store deletion, books cutover and the AI
    evidence readers import from it instead of `catalog/index.ts`. Until the sales move (PR 3a), erp-sync reads the
    sales posting port and fragments through `catalog/index.ts`.
  - The catalog quality and sync-ops read modules lose their ERP parts to two erp-sync root modules,
    `ProductReconciliationReadsModule` and `ErpnextSyncOpsReadsModule`, which the AI modules now also import.
  - Worker: the sync-failure alert's posting half moves to `worker/src/erp-sync/posting-failure-observation.ts`;
    the sale half stays in `worker/src/catalog`. The repository merges the two counts in the old order (store, then
    condition). The real-database `sync-failure-alert.integration.spec.ts` passes unchanged.
  - CI path globs: `tools/project-graph/graph.yaml` (stock and posting-sync tiers) and
    `.circleci/scripts/tia-risk-guard.cjs`, which must mirror it, name `apps/api/src/erp-sync/erpnext-*` instead
    of `apps/api/src/catalog/erpnext-*`. Path rename only: the same files select the same jobs.
