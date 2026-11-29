-- 0143_cashier_authorization_losses.down.sql
--
-- RT-1621: reverses 0143 by dropping `cashier_authorization_losses` only.
--
-- SAFETY: dropping the table discards every recorded authorization loss, so the
-- quarantine repair would again attribute a sale claimed inside a gap the
-- cashier was not authorized for, once the role or access was restored
-- (fail-open). This down therefore REFUSES while any row exists, in any tenant.
-- The table is FORCE ROW LEVEL SECURITY and the migration owner is NOSUPERUSER,
-- so a bare count would see no rows and fail open: the check pins the tenant
-- GUC per tenant (the 0106 pattern).

BEGIN;

DO $$
DECLARE
  t uuid;
  n bigint;
  recorded bigint := 0;
BEGIN
  IF to_regclass('cashier_authorization_losses') IS NOT NULL THEN
    -- Block new markers and wait for in-flight ones before counting, so no marker can commit between the count and
    -- the DROP; the lock is held until COMMIT.
    EXECUTE 'LOCK TABLE cashier_authorization_losses IN ACCESS EXCLUSIVE MODE';
    PERFORM set_config('app.is_platform_admin', 'true', true);
    PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
    FOR t IN SELECT id FROM tenants LOOP
      PERFORM set_config('app.current_tenant', t::text, true);
      EXECUTE 'SELECT count(*) FROM cashier_authorization_losses WHERE tenant_id = $1'
        INTO n USING t;
      recorded := recorded + n;
    END LOOP;
    IF recorded > 0 THEN
      RAISE EXCEPTION '0143 down refused: % recorded authorization loss(es); dropping them would fail open', recorded
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
END
$$;

DROP TABLE IF EXISTS cashier_authorization_losses;

COMMIT;
