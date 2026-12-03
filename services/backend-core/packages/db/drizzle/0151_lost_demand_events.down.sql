-- 0151_lost_demand_events.down.sql
--
-- RT-1695: reverses 0151 by dropping `lost_demand_events` only.
--
-- SAFETY: dropping the table discards every recorded lost-demand event, which
-- cannot be rebuilt (the terminals do not keep sent events). This down
-- therefore REFUSES while any row exists, in any tenant. The table is FORCE ROW
-- LEVEL SECURITY and the migration owner is NOSUPERUSER, so a bare count would
-- see no rows: the check pins the store sentinel '*' and the tenant GUC per
-- tenant (the 0106 / 0143 pattern).

BEGIN;

DO $$
DECLARE
  t uuid;
  n bigint;
  recorded bigint := 0;
BEGIN
  IF to_regclass('lost_demand_events') IS NOT NULL THEN
    -- Block new events and wait for in-flight ones before counting; held until COMMIT.
    EXECUTE 'LOCK TABLE lost_demand_events IN ACCESS EXCLUSIVE MODE';
    PERFORM set_config('app.is_platform_admin', 'true', true);
    PERFORM set_config('app.current_store', '*', true);
    PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
    FOR t IN SELECT id FROM tenants LOOP
      PERFORM set_config('app.current_tenant', t::text, true);
      EXECUTE 'SELECT count(*) FROM lost_demand_events WHERE tenant_id = $1'
        INTO n USING t;
      recorded := recorded + n;
    END LOOP;
    IF recorded > 0 THEN
      RAISE EXCEPTION '0151 down refused: % recorded lost-demand event(s) would be lost', recorded
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
END
$$;

DROP TABLE IF EXISTS lost_demand_events;

COMMIT;
