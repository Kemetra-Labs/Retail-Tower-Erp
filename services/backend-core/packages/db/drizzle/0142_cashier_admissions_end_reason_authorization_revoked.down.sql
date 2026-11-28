-- 0142_cashier_admissions_end_reason_authorization_revoked.down.sql — reverses 0142 (RT-1619).
--
-- One short transaction: ACCESS EXCLUSIVE is taken first (lock_timeout 2s), so no admission can be ended with the new
-- reason between the check and the swap; then it REFUSES (SQLSTATE P0001) while any admission carries
-- `authorization_revoked`. Narrowing the CHECK with such a row present would fail anyway, and remapping it to another
-- reason would erase the fact that the cashier lost their authorization, which the operator-attribution verifier
-- reads.
--
-- cashier_admissions is FORCE ROW LEVEL SECURITY with tenant-only policies (0035: no platform-admin branch) and the
-- production migration owner is not a superuser, so the guard reads under each tenant's app.current_tenant, with an
-- explicit tenant_id predicate, listing the tenants as platform admin (with the GUC pinned to the nil UUID first: an
-- unset or empty GUC would fail a policy's uuid cast); a bare SELECT would see no rows and let the rollback through
-- (the 0134 pattern). FORCE is never lifted. Every admission has a tenant (cashier_admissions.tenant_id references
-- tenants). Then the CHECK is restored to the three reasons of 0035.
--
-- Rerunnable: DROP CONSTRAINT IF EXISTS, and the guard only reads.

BEGIN;

SET LOCAL lock_timeout = '2s';

LOCK TABLE cashier_admissions IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  t uuid;
  n bigint := 0;
  m bigint;
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.current_tenant', t::text, true);
    EXECUTE 'SELECT count(*) FROM cashier_admissions WHERE tenant_id = $1 AND end_reason = ''authorization_revoked'''
      INTO m USING t;
    n := n + m;
  END LOOP;
  PERFORM set_config('app.is_platform_admin', '', true);
  PERFORM set_config('app.current_tenant', '', true);
  IF n > 0 THEN
    RAISE EXCEPTION '0142 down refused: % admission(s) ended with authorization_revoked', n
      USING HINT = 'Back up the rows, then decide; this rollback never erases why a cashier admission ended.';
  END IF;
END
$$;

ALTER TABLE cashier_admissions DROP CONSTRAINT IF EXISTS cashier_admissions_end_reason_valid;
ALTER TABLE cashier_admissions
  ADD CONSTRAINT cashier_admissions_end_reason_valid
  CHECK (end_reason IS NULL OR end_reason IN ('device_end', 'takeover', 'expired'));

COMMIT;
