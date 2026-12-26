-- 0201_pricing_sale_revalidation_findings.down.sql
--
-- RTV-20 B5 -- rollback for 0201. Findings are append-only evidence, so it
-- REFUSES while any row exists (the 0198 guard: every tenant is read under its
-- own pin, because the table FORCEs row level security). Rerunnable.

BEGIN;

SET LOCAL lock_timeout = '2s';

DO $$
DECLARE
  t uuid;
  n bigint;
  rows_found bigint := 0;
BEGIN
  IF to_regclass('pricing_sale_line_findings') IS NOT NULL THEN
    PERFORM set_config('app.is_platform_admin', 'true', true);
    LOCK TABLE pricing_sale_line_findings IN ACCESS EXCLUSIVE MODE;
    PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
    FOR t IN SELECT id FROM tenants LOOP
      PERFORM set_config('app.current_tenant', t::text, true);
      SELECT count(*) INTO n FROM pricing_sale_line_findings WHERE tenant_id = t;
      rows_found := rows_found + n;
    END LOOP;
    IF rows_found > 0 THEN
      RAISE EXCEPTION '0201 down refused: % pricing sale line finding row(s) exist; revalidation evidence would be lost', rows_found
        USING HINT = 'Back up the table and remove the rows as a superuser first.';
    END IF;
  END IF;
END
$$;

DROP TABLE IF EXISTS pricing_sale_line_findings;
DROP FUNCTION IF EXISTS pricing_sale_line_findings_append_only();

COMMIT;
