### Added
- RTV-92: a tenant with a books start date (none can have one yet; recording stays switched off) sends nothing to
  ERPNext until its opening balances have posted, and then everything that waited goes in its order. The submit of an
  opening batch checks what it depends on in one go and names everything unmet (`409 opening_preconditions_unmet`):
  the kinds the Connector accepts, ERPNext's books, open counts and the Transfers on the way, which the owner names as
  counted. It closes the sales, returns, Transfers and counts from before the start, also those that arrive later; a
  purchase is never closed. New `POST …/books-cutover/parts/offer-again` offers the refused parts of the latest batch
  again (owner only). Sale effects can't be switched on during the wait. Migration 0179 `[GATED]`. Contracts:
  `console-books-cutover` 1.5.0-draft, `posting-feed` 1.24.0-draft, `supplier-balance-feed` 1.3.0-draft.
