### Added
- RT-1702 `[GATED: migration, contract]`, owner delegation 2026-12-03 and the opening write family approval of
  2026-12-04 for lab and synthetic tenants only (RT-1684 comment 19798): the opening balance batch runtime.
  Migrations 0158 (append-only, FORCE RLS `books_cutover_batches` and `books_cutover_parts`; the two opening kinds on
  `erpnext_posting_status`) and 0159 (one opening posting row per tenant and external id, built concurrently).
  `consoleGetBooksCutover` and `consoleSubmitBooksCutoverBatch` (`console-books-cutover.openapi.yaml` 1.1.0-draft:
  required `unit` per stock line, `422 opening_connector_not_ready`) are served only for tenants named in
  `RT_BOOKS_CUTOVER_TENANT_ALLOWLIST` with `RT_BOOKS_CUTOVER_ENABLED=true`, otherwise 404. A balanced batch (exact
  decimals) becomes `opening_stock` parts of at most 500 lines and one `opening_ledger` work item on the posting feed.
  The feed never offers a sale dated before the cutover, holds a store's other work until its opening stock posts, and
  holds the ledger until every stock part of its batch posts. New grants: `docs/operations/sql/books-cutover-domain-grants.sql`.
