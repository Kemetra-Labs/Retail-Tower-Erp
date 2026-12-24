### Added
- RTV-81 (RTV-31 slice 2a) `[GATED: migration, contract]`: the day a tenant's books start in ERPNext, for lab and
  synthetic tenants only. Migration 0175 adds the append-only, FORCE RLS table `books_start_dates`.
  `console-books-cutover.openapi.yaml` 1.2.0-draft adds `consoleGetBooksStart` (the date and every unmet condition) and
  `consoleSetBooksStart` (owner only: a future day, movable until that day begins). Recording is switched off in the
  code everywhere, so the write answers 404 and no tenant's behaviour changes. When a tenant has a start date, its
  opening batch must use it (`409 books_start_mismatch`) and its opening invoices must be older. Run
  `docs/operations/sql/books-cutover-domain-grants.sql` again after the migration, or the API refuses to boot.
