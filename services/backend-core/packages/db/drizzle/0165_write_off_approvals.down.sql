-- 0165_write_off_approvals.down.sql -- reverses 0165_write_off_approvals.sql (RTV-28).
--
-- REFUSES (P0001) while any write-off request or record, or a limit a tenant chose, is stored: they are the evidence of
-- who wrote stock off and who approved it. Roll the runtime back first; removing such rows needs the owner's approval.
--
-- The tables are FORCE RLS and the production migration owner is not a superuser, so the guard reads under each tenant's
-- app.current_tenant (the 0163 pattern), after locking what it checks. lock_timeout is 2s: on a timeout nothing is
-- changed; retry at low traffic. Rerunnable.

BEGIN;

SET LOCAL lock_timeout = '2s';

LOCK TABLE tenant_inventory_settings, stock_counts IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  t uuid;
  n bigint := 0;
  m bigint;
BEGIN
  IF to_regclass('public.write_off_requests') IS NULL THEN
    RETURN;
  END IF;
  LOCK TABLE write_off_requests, write_off_records IN ACCESS EXCLUSIVE MODE;
  PERFORM set_config('app.is_platform_admin', 'true', true);
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.current_tenant', t::text, true);
    SELECT (SELECT count(*) FROM write_off_requests WHERE tenant_id = t)
         + (SELECT count(*) FROM write_off_records WHERE tenant_id = t)
         + (SELECT count(*) FROM tenant_inventory_settings WHERE tenant_id = t AND write_off_limit_mode IS NOT NULL)
      INTO m;
    n := n + m;
  END LOOP;
  PERFORM set_config('app.is_platform_admin', '', true);
  PERFORM set_config('app.current_tenant', '', true);
  IF n > 0 THEN
    RAISE EXCEPTION '0165 down refused: % row(s) of write-off approvals are stored', n
      USING HINT = 'Write-off requests, records and chosen limits are kept.';
  END IF;
END
$$;

DROP TABLE IF EXISTS write_off_records;
DROP TABLE IF EXISTS write_off_request_overlaps;
DROP TABLE IF EXISTS write_off_request_lines;
DROP TABLE IF EXISTS write_off_requests;
DROP FUNCTION IF EXISTS write_off_requests_insert_guard();
DROP FUNCTION IF EXISTS write_off_requests_guard();
DROP FUNCTION IF EXISTS write_off_append_only();

ALTER TABLE stock_counts DROP COLUMN IF EXISTS writer_xid;

ALTER TABLE tenant_inventory_settings
  DROP CONSTRAINT IF EXISTS tenant_inventory_settings_write_off_limit_change,
  DROP CONSTRAINT IF EXISTS tenant_inventory_settings_write_off_limit_shape,
  DROP COLUMN IF EXISTS write_off_limit_changed_by,
  DROP COLUMN IF EXISTS write_off_limit_changed_at,
  DROP COLUMN IF EXISTS write_off_limit_reason,
  DROP COLUMN IF EXISTS write_off_limit_amount,
  DROP COLUMN IF EXISTS write_off_limit_mode;

COMMIT;
