-- 0161_sale_line_discount_approver_check.down.sql
--
-- Owner decision 2026-12-09 (security audit, 'accept and flag'); no Jira issue -- rollback for
-- 0161_sale_line_discount_approver_check.sql: drops sale_lines.discount_approver_check with its CHECK.
--
-- The rollback REFUSES while any sale line carries a recorded approver check: it is an immutable sale fact (the
-- server's verdict at capture, which cannot be recomputed later), so dropping it is not something this file does
-- silently: back up and decide first.
--
-- sale_lines is FORCE ROW LEVEL SECURITY with tenant-only policies (0012: no platform-admin branch) and the
-- production migration owner is not a superuser, so the guard reads under each tenant's app.current_tenant,
-- with an explicit tenant_id predicate, listing the tenants as platform admin (with the GUC pinned to the nil
-- UUID first: an unset or empty GUC would fail a policy's uuid cast); a bare SELECT would see no rows and let
-- the rollback through. FORCE is never lifted. sale_lines is locked ACCESS EXCLUSIVE first, so no row can be
-- committed between the guard and the DROPs. Every line has a tenant (sale_lines.tenant_id references
-- tenants).
--
-- Rerunnable: every DROP is IF EXISTS, and the guard reads the column only while it exists.
-- Supports the UP -> DOWN -> UP round trip exercised by
-- packages/db/__tests__/migration/0161-sale-line-discount-approver-check.spec.ts and the full-chain down in
-- packages/db/__tests__/cli/migrate.spec.ts.

BEGIN;

SET LOCAL lock_timeout = '2s';

LOCK TABLE sale_lines IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  t uuid;
  n bigint := 0;
  m bigint;
  has_checks boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'sale_lines'
                    AND column_name = 'discount_approver_check')
    INTO has_checks;
  IF has_checks THEN
    PERFORM set_config('app.is_platform_admin', 'true', true);
    PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
    FOR t IN SELECT id FROM tenants LOOP
      PERFORM set_config('app.current_tenant', t::text, true);
      EXECUTE 'SELECT count(*) FROM sale_lines WHERE tenant_id = $1 AND discount_approver_check IS NOT NULL'
        INTO m USING t;
      n := n + m;
    END LOOP;
    PERFORM set_config('app.is_platform_admin', '', true);
    PERFORM set_config('app.current_tenant', '', true);
  END IF;
  IF n > 0 THEN
    RAISE EXCEPTION '0161 down refused: % sale line(s) carry a recorded discount approver check; the facts would be lost', n
      USING HINT = 'Back up the rows, then decide; this rollback never drops recorded sale facts.';
  END IF;
END
$$;

ALTER TABLE sale_lines DROP CONSTRAINT IF EXISTS sale_lines_discount_approver_check_allowed;
ALTER TABLE sale_lines
  DROP COLUMN IF EXISTS discount_approver_check;

COMMIT;
