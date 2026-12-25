-- 0185_shift_void_cash.down.sql -- test use only; forward-only in production.
--
-- Refused while a close reported its void cash: dropping these facts would turn a stated
-- "no void cash", and every flagged exception, into "does not say". The table is FORCE ROW LEVEL
-- SECURITY and the migration owner is not a superuser, so the guard reads under each tenant's
-- app.current_tenant (the 0070 pattern).

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  t uuid;
  rows_found bigint := 0;
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.current_tenant', t::text, true);
    rows_found := rows_found
      + (SELECT count(*) FROM shift_closes WHERE tenant_id = t AND void_cash_reported);
  END LOOP;
  IF rows_found > 0 THEN
    RAISE EXCEPTION '0185 down refused: % close(s) report their void cash', rows_found
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
END
$$;

DROP TABLE shift_void_lines;
DROP TABLE shift_void_claims;
ALTER TABLE shift_closes DROP COLUMN void_cash_reported;

COMMIT;
