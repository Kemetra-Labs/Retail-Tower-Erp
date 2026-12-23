-- 0163_pos_pricing_stream_state.down.sql -- reverses 0163_pos_pricing_stream_state.sql (RTV-20 B2).
--
-- REFUSES (P0001) while any offline pricing setting, device pricing state, clock incident or critical Change Set is
-- stored: they are published settings, and evidence a till does not send again. Roll the runtime back first; removing
-- such rows by hand needs the owner's approval. A critical revision always has a critical Change Set, so the set alone
-- is checked.
--
-- The tables are FORCE RLS with tenant policies and the production migration owner is not a superuser, so the guard
-- reads under each tenant's app.current_tenant with an explicit tenant_id predicate (the 0162 pattern). It first locks
-- every table it checks, so nothing can be written between the check and the drop.
--
-- Locks: ACCESS EXCLUSIVE until COMMIT, also on tenants, stores, devices and pricing_revision_stores (dropping a
-- foreign key locks the table it references), so every read of them waits. Run it at low traffic. lock_timeout is 2s: on
-- a timeout nothing is changed; retry.
--
-- Rerunnable: a second run finds nothing to check and every DROP is IF EXISTS.

BEGIN;

SET LOCAL lock_timeout = '2s';

LOCK TABLE change_sets, pricing_revisions IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  t uuid;
  n bigint := 0;
  m bigint;
BEGIN
  -- PL/pgSQL plans a statement when it first runs, so nothing below names a dropped object on a second run.
  IF to_regclass('public.pricing_offline_policy_revisions') IS NULL THEN
    RETURN;
  END IF;
  LOCK TABLE pricing_offline_policy_revisions, pricing_device_revision_state, pricing_device_clock_incidents
    IN ACCESS EXCLUSIVE MODE;
  PERFORM set_config('app.is_platform_admin', 'true', true);
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.current_tenant', t::text, true);
    SELECT (SELECT count(*) FROM pricing_offline_policy_revisions WHERE tenant_id = t)
         + (SELECT count(*) FROM pricing_device_revision_state WHERE tenant_id = t)
         + (SELECT count(*) FROM pricing_device_clock_incidents WHERE tenant_id = t)
         + (SELECT count(*) FROM change_sets WHERE tenant_id = t AND critical)
      INTO m;
    n := n + m;
  END LOOP;
  PERFORM set_config('app.is_platform_admin', '', true);
  PERFORM set_config('app.current_tenant', '', true);
  IF n > 0 THEN
    RAISE EXCEPTION '0163 down refused: % row(s) of POS pricing stream state are stored', n
      USING HINT = 'Offline pricing settings, device pricing state, clock incidents and critical Change Sets are kept.';
  END IF;
END
$$;

DROP TABLE IF EXISTS pricing_device_clock_incidents;
DROP TABLE IF EXISTS pricing_device_revision_state;
DROP TABLE IF EXISTS pricing_offline_policy_revisions;
DROP FUNCTION IF EXISTS pricing_device_revision_state_guard();
DROP FUNCTION IF EXISTS pricing_offline_policy_revisions_before_insert();

DROP TRIGGER IF EXISTS pricing_revisions_copy_critical ON pricing_revisions;
DROP FUNCTION IF EXISTS pricing_revisions_copy_critical();
DROP TRIGGER IF EXISTS change_sets_critical_guard ON change_sets;
DROP FUNCTION IF EXISTS change_sets_critical_guard();

ALTER TABLE pricing_revisions
  DROP CONSTRAINT IF EXISTS pricing_revisions_critical_emergency_only,
  DROP COLUMN IF EXISTS critical;
ALTER TABLE change_sets
  DROP CONSTRAINT IF EXISTS change_sets_critical_emergency_only,
  DROP COLUMN IF EXISTS critical;

COMMIT;
