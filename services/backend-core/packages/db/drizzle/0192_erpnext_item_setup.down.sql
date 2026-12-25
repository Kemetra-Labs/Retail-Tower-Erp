-- Rollback of 0192_erpnext_item_setup (RTV-147). Drops the three tables and the `created` link source.
--
-- REFUSES while any link has the source `created`, or any create request exists: they are the record of the Items the
-- Connector was asked to make. Settings, looks and chosen units are dropped: a person can choose them again.
-- Roll the API back first.
--
-- The tables are FORCE RLS and the production migration owner is not a superuser, so the guard reads under each tenant's
-- app.current_tenant (the 0154 pattern). Re-runnable.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  t uuid;
  n bigint := 0;
  m bigint;
BEGIN
  IF to_regclass('public.erpnext_item_setup_requests') IS NULL THEN
    RETURN;
  END IF;
  LOCK TABLE erpnext_item_map, erpnext_item_setup_requests IN ACCESS EXCLUSIVE MODE;
  PERFORM set_config('app.is_platform_admin', 'true', true);
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.current_tenant', t::text, true);
    SELECT (SELECT count(*) FROM erpnext_item_map WHERE tenant_id = t AND suggestion_source = 'created')
         + (SELECT count(*) FROM erpnext_item_setup_requests WHERE tenant_id = t AND kind = 'create')
      INTO m;
    n := n + m;
  END LOOP;
  PERFORM set_config('app.is_platform_admin', '', true);
  PERFORM set_config('app.current_tenant', '', true);
  IF n > 0 THEN
    RAISE EXCEPTION '0192 rollback refused: % created link(s) or create request(s) exist', n
      USING ERRCODE = 'restrict_violation';
  END IF;
END
$$;

DROP TABLE IF EXISTS erpnext_item_setup_products;
DROP TABLE IF EXISTS erpnext_item_setup_requests;
DROP TABLE IF EXISTS erpnext_item_setup_settings;

ALTER TABLE erpnext_item_map
  DROP CONSTRAINT IF EXISTS erpnext_item_map_suggestion_source_valid,
  ADD CONSTRAINT erpnext_item_map_suggestion_source_valid
    CHECK (suggestion_source IN ('barcode', 'item_code', 'manual'));

COMMIT;
