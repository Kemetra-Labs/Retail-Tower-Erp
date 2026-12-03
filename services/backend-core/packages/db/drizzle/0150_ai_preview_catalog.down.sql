-- 0150_ai_preview_catalog.down.sql
--
-- Reverses 0150 (RT-1641): removes ONLY the catalogue version `ai_preview@1`,
-- its one feature and its one meter. Every other catalogue row stays.
--
-- REFUSES while any entitlement revision names `ai_preview@1`: the revision's
-- foreign key (fk_tenant_ai_entitlements_catalog, ON DELETE RESTRICT) fails
-- the DELETE with 23503 and nothing is removed. An entitlement history cannot
-- be rebuilt, so removing a granted plan is not something this file does.
--
-- The catalogue tables are append-only for every role (0055 row triggers) and
-- FORCE RLS with no DELETE policy, and the migration owner is not a superuser.
-- So, inside this one transaction and under ACCESS EXCLUSIVE locks (no other
-- session can observe the window), the owner:
--   1. disables the three append-only ROW triggers (the TRUNCATE triggers stay);
--   2. adds a temporary DELETE policy limited to plan_code 'ai_preview';
--   3. deletes meters, then features, then the version;
--   4. drops the temporary policies and re-enables the triggers.
-- A failure anywhere rolls the whole transaction back, triggers and policies
-- included.
--
-- Rerunnable: with nothing to delete it changes nothing.

BEGIN;

SET LOCAL lock_timeout = '2s';

LOCK TABLE ai_plan_catalog, ai_plan_catalog_features, ai_plan_catalog_meters IN ACCESS EXCLUSIVE MODE;

ALTER TABLE ai_plan_catalog_meters DISABLE TRIGGER ai_plan_catalog_meters_append_only_row;
ALTER TABLE ai_plan_catalog_features DISABLE TRIGGER ai_plan_catalog_features_append_only_row;
ALTER TABLE ai_plan_catalog DISABLE TRIGGER ai_plan_catalog_append_only_row;

CREATE POLICY ai_plan_catalog_meters_0150_down ON ai_plan_catalog_meters
  FOR DELETE USING (plan_code = 'ai_preview');
CREATE POLICY ai_plan_catalog_features_0150_down ON ai_plan_catalog_features
  FOR DELETE USING (plan_code = 'ai_preview');
CREATE POLICY ai_plan_catalog_0150_down ON ai_plan_catalog
  FOR DELETE USING (plan_code = 'ai_preview');

DELETE FROM ai_plan_catalog_meters WHERE plan_code = 'ai_preview' AND catalog_version = 1;
DELETE FROM ai_plan_catalog_features WHERE plan_code = 'ai_preview' AND catalog_version = 1;
DELETE FROM ai_plan_catalog WHERE plan_code = 'ai_preview' AND catalog_version = 1;

DROP POLICY ai_plan_catalog_meters_0150_down ON ai_plan_catalog_meters;
DROP POLICY ai_plan_catalog_features_0150_down ON ai_plan_catalog_features;
DROP POLICY ai_plan_catalog_0150_down ON ai_plan_catalog;

ALTER TABLE ai_plan_catalog_meters ENABLE TRIGGER ai_plan_catalog_meters_append_only_row;
ALTER TABLE ai_plan_catalog_features ENABLE TRIGGER ai_plan_catalog_features_append_only_row;
ALTER TABLE ai_plan_catalog ENABLE TRIGGER ai_plan_catalog_append_only_row;

COMMIT;
