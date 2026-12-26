-- 0199_store_receipt_details — RTV-166, `[GATED: migration]`. The shop name, address and tax registration id
-- printed on a store's receipts, kept per store so a correction reaches every till without pairing it again.
-- Contract: store-receipt-details.openapi.yaml 1.0.0-draft.
--
-- One new table of immutable revisions (append-only: SELECT and INSERT policies only). A store's details are its
-- highest revision_number; no row means never saved, and the till keeps what it has. No backfill.
--
-- Re-runnable. Rollback: 0199_store_receipt_details.down.sql, which refuses while any revision exists.

BEGIN;

SET LOCAL lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS store_receipt_detail_revisions (
  id                   UUID         PRIMARY KEY,
  tenant_id            UUID         NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  store_id             UUID         NOT NULL,
  revision_number      INTEGER      NOT NULL,
  branch_name          TEXT         NOT NULL,
  branch_address       TEXT         NOT NULL,
  tax_registration_id  TEXT         NOT NULL,
  created_by_user_id   UUID         NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT now(),
  -- A revision can only name a store of its own tenant.
  CONSTRAINT fk_store_receipt_detail_revisions_store
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id) ON DELETE RESTRICT,
  -- One linear history per store: the backstop of the expectedRevisionId check, and the index of the latest read.
  CONSTRAINT uq_store_receipt_detail_revisions_number UNIQUE (tenant_id, store_id, revision_number),
  CONSTRAINT store_receipt_detail_revisions_number_positive CHECK (revision_number > 0),
  CONSTRAINT store_receipt_detail_revisions_name_bounds
    CHECK (length(branch_name) <= 256 AND branch_name ~ '\S'),
  CONSTRAINT store_receipt_detail_revisions_address_bounds
    CHECK (length(branch_address) <= 512 AND branch_address ~ '\S'),
  CONSTRAINT store_receipt_detail_revisions_tax_id_bounds
    CHECK (length(tax_registration_id) <= 64 AND tax_registration_id ~ '\S')
);

ALTER TABLE store_receipt_detail_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_receipt_detail_revisions FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS store_receipt_detail_revisions_tenant_read ON store_receipt_detail_revisions;
DROP POLICY IF EXISTS store_receipt_detail_revisions_tenant_insert ON store_receipt_detail_revisions;

CREATE POLICY store_receipt_detail_revisions_tenant_read ON store_receipt_detail_revisions
  FOR SELECT USING (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

CREATE POLICY store_receipt_detail_revisions_tenant_insert ON store_receipt_detail_revisions
  FOR INSERT WITH CHECK (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

COMMIT;
