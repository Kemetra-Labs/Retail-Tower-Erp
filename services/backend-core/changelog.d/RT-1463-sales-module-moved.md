### Changed
- RT-1463 (PR 3a of the catalog split): sale capture leaves `catalog/` and becomes its own module,
  `apps/api/src/sales/`, with no behaviour, route, operation id, DI token or SQL change.
  - Moved with `git mv`: `catalog/sales` to `sales/`, and `catalog/sale-sync-ops` to `sales/sale-sync-ops/`
    (owner decision RT-1463 comment 18302). Tests stay where they are; only their import paths change.
  - `module-map.json` gives the new `sales` module `sales`, every `sale_*` table, `refund_executions` and
    `tracked_line_validations`. The worker's existing `sales` directory joins the same module, so its six
    `sales`/`sale_lines`/`sale_sync_deadletters` baseline lines (13 counts) shrink away; SQL lines go from 315 to 309. The other baseline keys are
    renamed to the new paths, not added.
  - `sales/index.ts` is the module's public surface. `catalog/index.ts` no longer re-exports sales names; erp-sync,
    books cutover and Console sales import them from `sales/index.ts`.
  - `catalog/sync-ops-reads.module.ts` becomes `sales/sale-sync-ops-reads.module.ts` (same `SyncOpsReadsModule`).
  - Worker: the sync-failure alert's sale half moves from the worker `catalog` port to the worker `sales` port
    (`sales/sale-failure-observation.ts`); the worker `catalog` directory is gone.
  - `sql-fragment-inventory.unit.spec.ts`: the sales fragments' owner is `sales`, and the four `catalog/index.ts`
    re-export lines go.
  - CI path globs: the `sales` tier of `tools/project-graph/graph.yaml` names `apps/api/src/sales/**`, and the
    posting-sync tier names `apps/api/src/sales/sale-sync-ops/**`; `.circleci/scripts/tia-risk-guard.cjs` mirrors
    them. The moved files select the same jobs. New root files of `sales/` now fall in the `sales` tier, which
    selects more jobs, never fewer.
