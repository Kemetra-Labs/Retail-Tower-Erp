-- Rollback of 0197_stock_write_off_posting (RTV-32).
--
-- REFUSES (SQLSTATE P0001) while any write-off posting exists: it is the only record of what was sent to ERPNext. Back
-- it up and remove it explicitly first, with the owner's approval. A settings row alone does not refuse.
--
-- `write_off_postings` is FORCE ROW LEVEL SECURITY and the production migration owner is not a superuser, so the guard
-- reads under each tenant's app.current_tenant. Re-runnable.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  t uuid;
  n bigint;
  rows_found bigint := 0;
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.current_tenant', t::text, true);
    IF to_regclass('public.write_off_postings') IS NOT NULL THEN
      EXECUTE 'SELECT count(*) FROM write_off_postings WHERE tenant_id = $1' INTO n USING t;
      rows_found := rows_found + n;
    END IF;
    EXECUTE 'SELECT count(*) FROM erpnext_posting_status WHERE tenant_id = $1 AND kind = ''stock_write_off''' INTO n USING t;
    rows_found := rows_found + n;
  END LOOP;
  IF rows_found > 0 THEN
    RAISE EXCEPTION '0197 down refused: % write-off posting row(s) exist; back up and remove them explicitly first', rows_found;
  END IF;
END
$$;

DROP TABLE IF EXISTS write_off_postings;
DROP TABLE IF EXISTS tenant_write_off_posting_settings;

ALTER TABLE erpnext_posting_status
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_kind_valid,
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_count_shape;

ALTER TABLE erpnext_posting_status
  ADD CONSTRAINT erpnext_posting_status_kind_valid
    CHECK (kind IN ('sale_post', 'reversal', 'inventory_count', 'transfer_dispatch', 'transfer_receive',
                    'purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return',
                    'opening_stock', 'opening_ledger', 'drawer_cash')) NOT VALID,
  ADD CONSTRAINT erpnext_posting_status_count_shape
    CHECK ((kind = 'inventory_count'
            AND sale_id IS NULL
            AND count_session_id IS NOT NULL AND count_chunk IS NOT NULL
            AND count_chunk_total IS NOT NULL AND count_posting_datetime IS NOT NULL)
        OR (kind IN ('transfer_dispatch', 'transfer_receive',
                     'purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return',
                     'opening_stock', 'opening_ledger', 'drawer_cash')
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
