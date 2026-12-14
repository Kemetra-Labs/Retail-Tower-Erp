-- 0162_pricing_legacy_import_delta -- RT-1485 PR-16a-2b (spec 044 §4.3), `[GATED: migration]`.
-- Authorization: owner decision 2026-11-23, option "A: amend 0123", recorded on RT-1485 (comment 18554).
--
-- Spec 044 §4.3 publishes one `legacy_import` revision for every import run that changes something
-- (the delta import, R0 and R1 step 3). 0123 allowed a `legacy_import` set only once per tenant
-- (`ux_change_sets_one_legacy_import`) and only as revision 1 (`pricing_revisions_published`). This
-- migration amends those two rules and nothing else; 0123 itself is not edited (it is applied):
--
--   1. One UNPUBLISHED `legacy_import` set per tenant, instead of one live set. The import inserts
--      its set as a draft and publishes it in the same transaction, so this still serializes two
--      concurrent imports of a tenant (with the publish lock taken first), while every published
--      set, and a published set later `superseded` by a delta, stays.
--   2. A `legacy_import` revision may be any revision, not only revision 1. Every other check of
--      `pricing_revisions_published` is unchanged: the set is published at exactly this revision
--      with the matching kind, and a non-import publish record is complete.
--
-- Unchanged: a `legacy_import` set is still written only under app.system_privilege =
-- 'pricing_legacy_import' (change_sets_assert_legacy_import), has no lines or validation, and is
-- never edited, cancelled or validated through the API.
--
-- No new table, column, policy or grant: tools/module-boundaries/module-map.json and the domain
-- grants are unchanged.
--
-- Locks: DROP INDEX / CREATE UNIQUE INDEX take SHARE (+ ACCESS EXCLUSIVE for the drop) on
-- change_sets for a scan of a small table; CREATE OR REPLACE FUNCTION takes no table lock.
-- lock_timeout 2 s.
-- Rollback: 0162_pricing_legacy_import_delta.down.sql (refuses once a tenant has a second
-- `legacy_import` set or a `legacy_import` revision other than 1).

BEGIN;

SET LOCAL lock_timeout = '2s';

DROP INDEX IF EXISTS ux_change_sets_one_legacy_import;
-- One unpublished legacy import per tenant (a published, superseded or cancelled one does not block the next run).
CREATE UNIQUE INDEX ux_change_sets_one_open_legacy_import ON change_sets (tenant_id)
  WHERE kind = 'legacy_import' AND state = 'draft';

-- At COMMIT of a revision: it is a publish. Its Change Set is published at
-- exactly this revision (by this transaction: the revision is new), with the
-- matching kind (standard = 'publish'); and the publish record of a non-import
-- set is complete. 0162: a legacy import may be any revision (spec 044 §4.3).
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
    RETURN NULL;
  END IF;
  PERFORM public.price_change_set_publish_record_check(NEW.tenant_id, cs.id, cs.version, NEW.revision_no);
  RETURN NULL;
END
$$;

COMMIT;
