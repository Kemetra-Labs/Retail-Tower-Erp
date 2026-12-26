-- 0196_stock_write_off_posting — Jira RTV-32 step 3 (`[GATED: migration]`). Posting kind `stock_write_off` of
-- posting-feed.yaml 1.26.0-draft: each hand movement that lowers stock becomes one ERPNext Stock Entry "Material Issue".
--
-- Everything is additive and dark. No tenant has a settings row, and the code refuses to turn the setting on
-- (`WRITE_OFF_POSTING_DEFAULT`), so no posting row is written.
--
-- Changes:
--   1. tenant_write_off_posting_settings: the per-tenant switch (+ who/when); no row reads off.
--   2. write_off_postings: what a posting row sends, frozen when the movement is recorded. Append-only. UNIQUE
--      (tenant, movement) is why a movement can be sent once, so the posting table needs no index of its own.
--   3. erpnext_posting_status: `kind` gains `stock_write_off`, in the "no sale, no count columns" arm of the shape CHECK.
--
-- Locking: the two new tables lock nothing that is in use. The posting CHECKs are swapped NOT VALID under lock_timeout 5s
-- and validated under SHARE UPDATE EXCLUSIVE. Every existing row already satisfies them.
-- Re-runnable. Rollback: 0196_stock_write_off_posting.down.sql.

BEGIN;

SET LOCAL lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS tenant_write_off_posting_settings (
  tenant_id           UUID        PRIMARY KEY REFERENCES tenants(id) ON DELETE RESTRICT,
  posting_enabled     BOOLEAN     NOT NULL,
  posting_changed_at  TIMESTAMPTZ NOT NULL,
  posting_changed_by  UUID        NOT NULL
);

ALTER TABLE tenant_write_off_posting_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_write_off_posting_settings FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_write_off_posting_settings_tenant_read ON tenant_write_off_posting_settings;
DROP POLICY IF EXISTS tenant_write_off_posting_settings_tenant_insert ON tenant_write_off_posting_settings;
DROP POLICY IF EXISTS tenant_write_off_posting_settings_tenant_update ON tenant_write_off_posting_settings;

CREATE POLICY tenant_write_off_posting_settings_tenant_read ON tenant_write_off_posting_settings
  FOR SELECT USING (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

CREATE POLICY tenant_write_off_posting_settings_tenant_insert ON tenant_write_off_posting_settings
  FOR INSERT WITH CHECK (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

CREATE POLICY tenant_write_off_posting_settings_tenant_update ON tenant_write_off_posting_settings
  FOR UPDATE USING (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END)
  WITH CHECK (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

CREATE TABLE IF NOT EXISTS write_off_postings (
  intent_id              UUID          PRIMARY KEY,
  tenant_id              UUID          NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  movement_id            UUID          NOT NULL,
  store_id               UUID          NOT NULL,
  erpnext_item_ref       TEXT          NOT NULL CHECK (char_length(erpnext_item_ref) BETWEEN 1 AND 140),
  erpnext_warehouse_ref  TEXT          NOT NULL CHECK (char_length(erpnext_warehouse_ref) BETWEEN 1 AND 140),
  quantity               NUMERIC(19,4) NOT NULL CHECK (quantity > 0),
  unit                   TEXT          NOT NULL,
  business_date          DATE          NOT NULL,
  occurred_at            TIMESTAMPTZ   NOT NULL,
  CONSTRAINT write_off_postings_movement_once UNIQUE (tenant_id, movement_id)
);

ALTER TABLE write_off_postings ENABLE ROW LEVEL SECURITY;
ALTER TABLE write_off_postings FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS write_off_postings_tenant_read ON write_off_postings;
DROP POLICY IF EXISTS write_off_postings_tenant_insert ON write_off_postings;
DROP POLICY IF EXISTS write_off_postings_tenant_update ON write_off_postings;

CREATE POLICY write_off_postings_tenant_read ON write_off_postings
  FOR SELECT USING (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

CREATE POLICY write_off_postings_tenant_insert ON write_off_postings
  FOR INSERT WITH CHECK (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

COMMIT;

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE erpnext_posting_status
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_kind_valid,
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_count_shape;

ALTER TABLE erpnext_posting_status
  ADD CONSTRAINT erpnext_posting_status_kind_valid
    CHECK (kind IN ('sale_post', 'reversal', 'inventory_count', 'transfer_dispatch', 'transfer_receive',
                    'purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return',
                    'opening_stock', 'opening_ledger', 'drawer_cash', 'stock_write_off')) NOT VALID,
  ADD CONSTRAINT erpnext_posting_status_count_shape
    CHECK ((kind = 'inventory_count'
            AND sale_id IS NULL
            AND count_session_id IS NOT NULL AND count_chunk IS NOT NULL
            AND count_chunk_total IS NOT NULL AND count_posting_datetime IS NOT NULL)
        OR (kind IN ('transfer_dispatch', 'transfer_receive',
                     'purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return',
                     'opening_stock', 'opening_ledger', 'drawer_cash', 'stock_write_off')
            AND sale_id IS NULL
            AND count_session_id IS NULL AND count_chunk IS NULL
            AND count_chunk_total IS NULL AND count_posting_datetime IS NULL)
        OR (kind IN ('sale_post', 'reversal')
            AND sale_id IS NOT NULL
            AND count_session_id IS NULL AND count_chunk IS NULL
            AND count_chunk_total IS NULL AND count_posting_datetime IS NULL)) NOT VALID;

COMMIT;

-- Validation under SHARE UPDATE EXCLUSIVE (reads and writes continue).
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE erpnext_posting_status VALIDATE CONSTRAINT erpnext_posting_status_kind_valid;
ALTER TABLE erpnext_posting_status VALIDATE CONSTRAINT erpnext_posting_status_count_shape;
COMMIT;
