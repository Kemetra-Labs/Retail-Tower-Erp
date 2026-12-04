-- Rollback of 0158_books_cutover (RT-1702). Run 0159 down first (the runner does, in reverse order).
--
-- REFUSES (SQLSTATE P0001) while any opening balance batch or opening posting row exists: a batch is the audited record
-- of the tenant's previous books and the only link between it and its ERP documents. Back them up and delete them
-- explicitly first, with the owner's approval.
--
-- The tables are FORCE ROW LEVEL SECURITY and the production migration owner is not a superuser, so the guard reads
-- under app.is_platform_admin and each tenant's app.current_tenant (the 0154 pattern); a bare SELECT would see no rows.
-- Re-runnable: a second run (the tables already gone) only re-asserts the 0154 CHECKs.

BEGIN;

SET LOCAL lock_timeout = '5s';

LOCK TABLE erpnext_posting_status IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  t uuid;
  n bigint;
  rows_found bigint := 0;
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  IF to_regclass('books_cutover_batches') IS NOT NULL THEN
    LOCK TABLE books_cutover_batches IN ACCESS EXCLUSIVE MODE;
    EXECUTE 'SELECT count(*) FROM books_cutover_batches' INTO n;
    rows_found := rows_found + n;
  END IF;
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.current_tenant', t::text, true);
    EXECUTE 'SELECT count(*) FROM erpnext_posting_status WHERE tenant_id = $1 AND kind IN (''opening_stock'', ''opening_ledger'')'
      INTO n USING t;
    rows_found := rows_found + n;
  END LOOP;
  IF rows_found > 0 THEN
    RAISE EXCEPTION '0158 down refused: % opening balance batch or opening posting row(s) exist; back up and delete them explicitly first', rows_found;
  END IF;
  PERFORM set_config('app.is_platform_admin', 'false', true);
END
$$;

DROP TABLE IF EXISTS books_cutover_parts;
DROP TABLE IF EXISTS books_cutover_batches;

-- The 0154 CHECKs, as they were, added NOT VALID so the ACCESS EXCLUSIVE lock is not held for a scan of the posting
-- history; the second transaction validates them under SHARE UPDATE EXCLUSIVE (posting keeps running), as the up does.
ALTER TABLE erpnext_posting_status
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_kind_valid,
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_count_shape,
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_store_required;
ALTER TABLE erpnext_posting_status
  ADD CONSTRAINT erpnext_posting_status_kind_valid
    CHECK (kind IN ('sale_post', 'reversal', 'inventory_count', 'transfer_dispatch', 'transfer_receive',
                    'purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return')) NOT VALID,
  ADD CONSTRAINT erpnext_posting_status_count_shape
    CHECK ((kind = 'inventory_count'
            AND sale_id IS NULL
            AND count_session_id IS NOT NULL AND count_chunk IS NOT NULL
            AND count_chunk_total IS NOT NULL AND count_posting_datetime IS NOT NULL)
        OR (kind IN ('transfer_dispatch', 'transfer_receive',
                     'purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return')
            AND sale_id IS NULL
            AND count_session_id IS NULL AND count_chunk IS NULL
            AND count_chunk_total IS NULL AND count_posting_datetime IS NULL)
        OR (kind IN ('sale_post', 'reversal')
            AND sale_id IS NOT NULL
            AND count_session_id IS NULL AND count_chunk IS NULL
            AND count_chunk_total IS NULL AND count_posting_datetime IS NULL)) NOT VALID,
  ADD CONSTRAINT erpnext_posting_status_store_required
    CHECK (store_id IS NOT NULL OR kind IN ('purchase_invoice', 'supplier_payment')) NOT VALID;

COMMIT;

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE erpnext_posting_status VALIDATE CONSTRAINT erpnext_posting_status_kind_valid;
ALTER TABLE erpnext_posting_status VALIDATE CONSTRAINT erpnext_posting_status_count_shape;
ALTER TABLE erpnext_posting_status VALIDATE CONSTRAINT erpnext_posting_status_store_required;

COMMIT;
