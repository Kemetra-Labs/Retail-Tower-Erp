-- 0162_pricing_legacy_import_delta.down.sql
--
-- RT-1485 PR-16a-2b -- rollback for 0162_pricing_legacy_import_delta.sql: restores 0123's
-- `ux_change_sets_one_legacy_import` (one live legacy import per tenant) and its
-- `pricing_revisions_published` (a legacy import is revision 1).
--
-- The rollback REFUSES once any tenant has a non-cancelled `legacy_import` set that is not published
-- at revision 1 (a delta import, or an unpublished one): those are published Pricing facts (spec 041, decision 534)
-- that the restored rules would contradict, and nothing here rewrites them.
--
-- change_sets and pricing_revisions are FORCE ROW LEVEL SECURITY with tenant policies and the
-- production migration owner is not a superuser, so the guard reads under each tenant's
-- app.current_tenant with an explicit tenant_id predicate (the 0161 pattern). change_sets is locked
-- SHARE ROW EXCLUSIVE first, so no import can commit between the guard and the index swap.
--
-- Rerunnable: the DROP is IF EXISTS, the CREATE is IF NOT EXISTS. Supports the UP -> DOWN -> UP
-- round trip of packages/db/__tests__/migration/0162-pricing-legacy-import-delta.spec.ts.

BEGIN;

SET LOCAL lock_timeout = '2s';

LOCK TABLE change_sets IN SHARE ROW EXCLUSIVE MODE;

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
    -- Every live import but a revision-1 one: a delta (or an unpublished draft 0123's index would refuse).
    SELECT count(*) INTO m FROM change_sets
     WHERE tenant_id = t AND kind = 'legacy_import' AND state <> 'cancelled' AND revision_no IS DISTINCT FROM 1;
    n := n + m;
  END LOOP;
  PERFORM set_config('app.is_platform_admin', '', true);
  PERFORM set_config('app.current_tenant', '', true);
  IF n > 0 THEN
    RAISE EXCEPTION '0162 down refused: % delta legacy import(s) are published; 0123''s rules would contradict them', n
      USING HINT = 'Published Pricing revisions are immutable (decision 534); this rollback never rewrites them.';
  END IF;
END
$$;

DROP INDEX IF EXISTS ux_change_sets_one_open_legacy_import;
CREATE UNIQUE INDEX IF NOT EXISTS ux_change_sets_one_legacy_import ON change_sets (tenant_id)
  WHERE kind = 'legacy_import' AND state <> 'cancelled';

CREATE OR REPLACE FUNCTION pricing_revisions_published() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
DECLARE
  cs public.change_sets%ROWTYPE;
BEGIN
  PERFORM public.price_change_set_assert_tenant(NEW.tenant_id);
  SELECT * INTO cs FROM public.change_sets c WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.change_set_id;
  IF cs.revision_no IS DISTINCT FROM NEW.revision_no THEN
    RAISE EXCEPTION 'pricing revision % of tenant %: change set % is not published at it', NEW.revision_no, NEW.tenant_id, NEW.change_set_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF (CASE cs.kind WHEN 'standard' THEN 'publish' ELSE cs.kind END) IS DISTINCT FROM NEW.kind THEN
    RAISE EXCEPTION 'pricing revision % of tenant %: a % change set publishes a % revision, not %',
      NEW.revision_no, NEW.tenant_id, cs.kind, CASE cs.kind WHEN 'standard' THEN 'publish' ELSE cs.kind END, NEW.kind
      USING ERRCODE = 'check_violation';
  END IF;
  IF cs.kind = 'legacy_import' THEN
    IF NEW.revision_no <> 1 THEN
      RAISE EXCEPTION 'tenant %: a legacy import is the first Pricing Revision, not %', NEW.tenant_id, NEW.revision_no
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
  END IF;
  PERFORM public.price_change_set_publish_record_check(NEW.tenant_id, cs.id, cs.version, NEW.revision_no);
  RETURN NULL;
END
$$;

COMMIT;
