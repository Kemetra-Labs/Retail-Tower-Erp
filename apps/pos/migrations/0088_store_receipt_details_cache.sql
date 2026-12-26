-- RTV-166 — the till's copy of its store's receipt details (shop name, address,
-- tax registration number), read from Backend-Core
-- (`GET /api/pos/v1/store/receipt-details`).
--
-- One row at most (`id = 1`): the last saved details the server answered for
-- (tenant_id, branch_id), with the answer's ETag. A new sale stamps these
-- instead of the values typed at pairing; with no row, the pairing values are
-- used as before. A row of another tenant or branch is ignored by the code.
-- Finished sales keep their own copy on `sales` and are never touched.
--
-- ## §A2 migration safety
--
-- Additive only: one new table, shipped empty. No existing table is touched and
-- there is no backfill.
--
-- ## Rollback (manual, not run by the app)
--
-- Downgrades are unsupported (`SchemaAheadError`, RT-320). By hand:
-- `DROP TABLE store_receipt_details_cache;` The next read fills it again.

CREATE TABLE IF NOT EXISTS store_receipt_details_cache (
  id                   INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  tenant_id            TEXT    NOT NULL CHECK (length(tenant_id) > 0),
  branch_id            TEXT    NOT NULL CHECK (length(branch_id) > 0),
  revision_id          TEXT    NOT NULL CHECK (length(revision_id) = 36),
  branch_name          TEXT    NOT NULL CHECK (length(branch_name) > 0),
  branch_address       TEXT    NOT NULL CHECK (length(branch_address) > 0),
  tax_registration_id  TEXT    NOT NULL CHECK (length(tax_registration_id) > 0),
  etag                 TEXT    CHECK (etag IS NULL OR length(etag) > 0),
  fetched_at           TEXT    NOT NULL
);
