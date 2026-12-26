-- 0198_sale_pricing_capture.down.sql
--
-- RTV-20 B5 -- rollback for 0198. The rows are frozen sale facts, so it REFUSES
-- while any row exists (the 0122 guard: every tenant is read under its own pin,
-- because both tables FORCE row level security). Rerunnable.

BEGIN;

SET LOCAL lock_timeout = '2s';

DO $$
DECLARE
  tbl text;
  t uuid;
  n bigint;
  rows_found bigint := 0;
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  FOREACH tbl IN ARRAY ARRAY['sale_line_pricing_capture', 'sale_pricing_context'] LOOP
    IF to_regclass(tbl) IS NULL THEN
      CONTINUE;
    END IF;
    EXECUTE format('LOCK TABLE %I IN ACCESS EXCLUSIVE MODE', tbl);
    PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
    FOR t IN SELECT id FROM tenants LOOP
      PERFORM set_config('app.current_tenant', t::text, true);
      EXECUTE format('SELECT count(*) FROM %I WHERE tenant_id = $1', tbl) INTO n USING t;
      rows_found := rows_found + n;
    END LOOP;
  END LOOP;
  IF rows_found > 0 THEN
    RAISE EXCEPTION '0198 down refused: % sale pricing capture row(s) exist; sale facts would be lost', rows_found
      USING HINT = 'Back up the tables and remove the rows as a superuser first.';
  END IF;
END
$$;

DROP TABLE IF EXISTS sale_line_pricing_capture;
DROP TABLE IF EXISTS sale_pricing_context;
DROP FUNCTION IF EXISTS sale_pricing_capture_append_only();

COMMIT;
