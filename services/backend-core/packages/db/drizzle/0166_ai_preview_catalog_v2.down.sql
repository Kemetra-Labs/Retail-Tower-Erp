-- 0166_ai_preview_catalog_v2.down.sql
--
-- Reverses 0166 (RTV-62): removes ONLY the catalogue version `ai_preview@2`, its four features and its four
-- meters. `ai_preview@1` and every other catalogue row stay.
--
-- REFUSES (23503, nothing removed) while an entitlement revision names `ai_preview@2`: an entitlement history
-- cannot be rebuilt. Revoking a grant does not lift this, because revisions are append-only.
--
-- Same method as 0150's down, in one transaction under ACCESS EXCLUSIVE locks: disable the three append-only ROW
-- triggers, add temporary DELETE policies limited to this one version, delete meters, features and the version,
-- then drop the policies and re-enable the triggers. A failure rolls everything back. Rerunnable.

BEGIN;

SET LOCAL lock_timeout = '2s';

LOCK TABLE ai_plan_catalog, ai_plan_catalog_features, ai_plan_catalog_meters IN ACCESS EXCLUSIVE MODE;

ALTER TABLE ai_plan_catalog_meters DISABLE TRIGGER ai_plan_catalog_meters_append_only_row;
ALTER TABLE ai_plan_catalog_features DISABLE TRIGGER ai_plan_catalog_features_append_only_row;
ALTER TABLE ai_plan_catalog DISABLE TRIGGER ai_plan_catalog_append_only_row;

CREATE POLICY ai_plan_catalog_meters_0166_down ON ai_plan_catalog_meters
  FOR DELETE USING (plan_code = 'ai_preview' AND catalog_version = 2);
CREATE POLICY ai_plan_catalog_features_0166_down ON ai_plan_catalog_features
  FOR DELETE USING (plan_code = 'ai_preview' AND catalog_version = 2);
CREATE POLICY ai_plan_catalog_0166_down ON ai_plan_catalog
  FOR DELETE USING (plan_code = 'ai_preview' AND catalog_version = 2);

DELETE FROM ai_plan_catalog_meters WHERE plan_code = 'ai_preview' AND catalog_version = 2;
DELETE FROM ai_plan_catalog_features WHERE plan_code = 'ai_preview' AND catalog_version = 2;
DELETE FROM ai_plan_catalog WHERE plan_code = 'ai_preview' AND catalog_version = 2;

DROP POLICY ai_plan_catalog_meters_0166_down ON ai_plan_catalog_meters;
DROP POLICY ai_plan_catalog_features_0166_down ON ai_plan_catalog_features;
DROP POLICY ai_plan_catalog_0166_down ON ai_plan_catalog;

ALTER TABLE ai_plan_catalog_meters ENABLE TRIGGER ai_plan_catalog_meters_append_only_row;
ALTER TABLE ai_plan_catalog_features ENABLE TRIGGER ai_plan_catalog_features_append_only_row;
ALTER TABLE ai_plan_catalog ENABLE TRIGGER ai_plan_catalog_append_only_row;

COMMIT;
