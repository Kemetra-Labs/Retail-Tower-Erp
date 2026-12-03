-- Rollback of 0152_purchasing (RT-1691). REFUSES while any supplier, purchasing document or purchase posting row
-- exists: they are the record of stock that came in or went back and the only link between it and its ERP document.
-- Back them up and delete them explicitly first. A tenant whose purchase posting switch is on is NOT refused by the
-- switch alone: it is a dark-by-default flag that only gates the rows this guard already protects.
-- The tables are FORCE ROW LEVEL SECURITY and the production migration owner is not a superuser, so the guard reads
-- under app.is_platform_admin and each tenant's app.current_tenant (the 0114 / 0116 / 0125 pattern); a bare SELECT
-- would see no rows. Movements with a purchase event type are covered: each one belongs to a receipt, invoice or
-- return line, so a refusal on those rows also covers them.

BEGIN;

DO $$
DECLARE
  t uuid;
  n bigint;
  rows_found bigint := 0;
BEGIN
  IF to_regclass('suppliers') IS NULL THEN
    RETURN;
  END IF;
  LOCK TABLE suppliers IN ACCESS EXCLUSIVE MODE;
  LOCK TABLE erpnext_posting_status IN ACCESS EXCLUSIVE MODE;
  PERFORM set_config('app.is_platform_admin', 'true', true);
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.current_tenant', t::text, true);
    EXECUTE 'SELECT count(*) FROM suppliers WHERE tenant_id = $1' INTO n USING t;
    rows_found := rows_found + n;
    EXECUTE 'SELECT count(*) FROM erpnext_posting_status WHERE tenant_id = $1 AND kind IN (''purchase_receipt'', ''purchase_invoice'', ''supplier_payment'', ''purchase_return'')'
      INTO n USING t;
    rows_found := rows_found + n;
    EXECUTE 'SELECT count(*) FROM stock_movements WHERE tenant_id = $1 AND event_type IN (''purchase_receipt'', ''purchase_return'')'
      INTO n USING t;
    rows_found := rows_found + n;
  END LOOP;
  IF rows_found > 0 THEN
    RAISE EXCEPTION '0152 down refused: % supplier, purchase posting or purchase movement row(s) exist; back up and delete them explicitly first', rows_found;
  END IF;
END
$$;

DROP TABLE IF EXISTS supplier_return_lines;
DROP TABLE IF EXISTS supplier_returns;
DROP TABLE IF EXISTS supplier_payment_allocations;
DROP TABLE IF EXISTS supplier_payments;
ALTER TABLE IF EXISTS goods_receipts DROP CONSTRAINT IF EXISTS fk_goods_receipts_invoice;
DROP TABLE IF EXISTS supplier_invoice_lines;
DROP TABLE IF EXISTS supplier_invoices;
DROP TABLE IF EXISTS goods_receipt_lines;
DROP TABLE IF EXISTS goods_receipts;
DROP TABLE IF EXISTS suppliers;
DROP TABLE IF EXISTS tenant_purchasing_settings;

ALTER TABLE stock_movements
  DROP CONSTRAINT IF EXISTS stock_movements_event_origin_consistent,
  DROP CONSTRAINT IF EXISTS stock_movements_event_type_allowed;
ALTER TABLE stock_movements
  ADD CONSTRAINT stock_movements_event_type_allowed
    CHECK (event_type IS NULL OR event_type IN (
      'sale', 'sale_void', 'sale_return', 'transfer', 'count', 'adjustment',
      'erp_procurement_receipt', 'erp_manufacturing', 'erp_opening_stock',
      'erp_correction')),
  ADD CONSTRAINT stock_movements_event_origin_consistent
    CHECK (event_type IS NULL
        OR (origin = 'retail') = (event_type IN (
             'sale', 'sale_void', 'sale_return', 'transfer', 'count', 'adjustment')));

ALTER TABLE erpnext_posting_status
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_store_required,
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_count_shape,
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_kind_valid;
ALTER TABLE erpnext_posting_status
  ADD CONSTRAINT erpnext_posting_status_kind_valid
    CHECK (kind IN ('sale_post', 'reversal', 'inventory_count', 'transfer_dispatch', 'transfer_receive')),
  ADD CONSTRAINT erpnext_posting_status_count_shape
    CHECK ((kind = 'inventory_count'
            AND sale_id IS NULL
            AND count_session_id IS NOT NULL AND count_chunk IS NOT NULL
            AND count_chunk_total IS NOT NULL AND count_posting_datetime IS NOT NULL)
        OR (kind IN ('transfer_dispatch', 'transfer_receive')
            AND sale_id IS NULL
            AND count_session_id IS NULL AND count_chunk IS NULL
            AND count_chunk_total IS NULL AND count_posting_datetime IS NULL)
        OR (kind IN ('sale_post', 'reversal')
            AND sale_id IS NOT NULL
            AND count_session_id IS NULL AND count_chunk IS NULL
            AND count_chunk_total IS NULL AND count_posting_datetime IS NULL));
ALTER TABLE erpnext_posting_status
  ALTER COLUMN store_id SET NOT NULL;

COMMIT;
