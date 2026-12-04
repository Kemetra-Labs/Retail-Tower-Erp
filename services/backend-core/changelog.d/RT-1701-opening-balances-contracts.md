### Added
- RT-1701 `[GATED: contract]`, W10 RT-1684 slice I-a (owner decision RT-1684
  comment 19798: lab and synthetic tenants only; plan Confluence 105742337):
  contract-only OpenAPI for opening balances. `console-books-cutover.openapi.yaml`
  (1.0.0-draft) reads the books cutover status per store (owner and tenant
  admin) and submits one balanced opening batch (owner only, idempotent,
  concurrency-checked, accountant sign-off digest, a
  `books_cutover.batch_submitted` audit row). `erpnext-connector/posting-feed.yaml`
  1.20.0-draft RESERVES the `opening_stock` (Stock Reconciliation, Opening
  Stock) and `opening_ledger` (Opening Invoice Creation Tool plus an opening
  Journal Entry) kinds with flat schemas referenced by nothing
  (`PostingWorkItem.kind` unchanged; Backend-Core must not emit them). No
  runtime, route, migration or consumer change.
