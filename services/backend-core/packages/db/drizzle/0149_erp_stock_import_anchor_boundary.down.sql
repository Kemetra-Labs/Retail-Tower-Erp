-- 0149_erp_stock_import_anchor_boundary.down.sql
--
-- Reverses 0149 (RT-1630): restores the 0096 findings kind CHECK without `anchor_boundary`. Rerunnable.
--
-- SAFETY: refuses while any `anchor_boundary` finding exists. Findings are append-only review records; such a row
-- cannot survive the narrower CHECK, and deleting it would hide a row left for manual review. Back up and resolve
-- them explicitly first.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  t uuid;
  n bigint;
  rows_found bigint := 0;
BEGIN
  IF to_regclass('erp_stock_import_findings') IS NULL THEN
    RETURN;
  END IF;
  LOCK TABLE erp_stock_import_findings IN SHARE MODE;
  -- FORCE RLS (0096): count per tenant under its own GUC (tenants is read as platform admin).
  PERFORM set_config('app.is_platform_admin', 'true', true);
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.current_tenant', t::text, true);
    EXECUTE 'SELECT count(*) FROM erp_stock_import_findings WHERE tenant_id = $1 AND kind = ''anchor_boundary'''
      INTO n USING t;
    rows_found := rows_found + n;
  END LOOP;
  IF rows_found > 0 THEN
    RAISE EXCEPTION '0149 down refused: % anchor_boundary finding(s) exist; back up and resolve them explicitly first', rows_found;
  END IF;
END
$$;

ALTER TABLE erp_stock_import_findings
  DROP CONSTRAINT IF EXISTS erp_stock_import_findings_kind_allowed;
ALTER TABLE erp_stock_import_findings
  ADD CONSTRAINT erp_stock_import_findings_kind_allowed
    CHECK (kind IN (
      'unattributed_erp_movement',
      'unknown_item',
      'uom_mismatch',
      'unmapped_warehouse',
      'unkeyable_row',
      'quantity_precision',
      'duplicate_effect_key',
      'tracking_mismatch'));

COMMIT;
