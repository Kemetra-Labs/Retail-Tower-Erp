-- 0166_ai_preview_catalog_v2.sql
--
-- Jira RTV-62 (legacy provenance RT-1641, migration 0150). Publishes the AI plan catalogue version
-- `ai_preview@2`: the four Asks that have code and screens today, one request meter each.
--   ai.manager_sales.ask_explain    (also in ai_preview@1)
--   ai.manager_shift.ask_explain
--   ai.manager_catalog.ask_explain
--   ai.manager_ops.ask_explain
-- `[GATED: migration]`. Applying it to a lab or live database is a separate step.
--
-- WHY A NEW VERSION: a published version is sealed (0055 `ai_plan_catalog_version_open`), so the three
-- missing Asks cannot join `ai_preview@1`. A revision that names version 1 keeps exactly what it had.
--
-- WHAT IT DOES NOT DO: it grants nothing. A catalogue version is a menu; a tenant reaches it only through a
-- platform-admin entitlement revision (RT-664 `AiEntitlementGrants`). Every tenant stays default-deny.
-- `ai_preview` stays a non-commercial preview plan: no price, rate or cost.
--
-- Meters: unit `request`, calendar month, tenant scope, 500 requests per Ask, as in version 1. The Asks are
-- Tier 0 (no model), so the limit is a guard against runaway use, not a cost cap.
--
-- How it is written: as 0150. The catalogue is FORCE RLS and the migration owner is not a superuser, so the
-- INSERTs run with the platform-admin GUC set LOCAL; the version, its features and its meters are one transaction.
--
-- DATA-LIFECYCLE CLASSIFICATION (§XIV): business configuration. No PII, no free text, no money.
-- Lock impact: three small INSERTs; no table is altered or scanned.
-- Reversal: 0166_ai_preview_catalog_v2.down.sql REFUSES while a revision names `ai_preview@2`.

BEGIN;

SET LOCAL lock_timeout = '2s';

SELECT set_config('app.is_platform_admin', 'true', true);

INSERT INTO ai_plan_catalog (plan_code, catalog_version) VALUES ('ai_preview', 2);

INSERT INTO ai_plan_catalog_features (plan_code, catalog_version, feature_id)
VALUES
  ('ai_preview', 2, 'ai.manager_sales.ask_explain'),
  ('ai_preview', 2, 'ai.manager_shift.ask_explain'),
  ('ai_preview', 2, 'ai.manager_catalog.ask_explain'),
  ('ai_preview', 2, 'ai.manager_ops.ask_explain');

INSERT INTO ai_plan_catalog_meters
  (plan_code, catalog_version, feature_id, meter, unit, window_kind, meter_scope, limit_value)
VALUES
  ('ai_preview', 2, 'ai.manager_sales.ask_explain', 'ai.manager_sales.ask_explain.requests', 'request', 'month', 'tenant', 500),
  ('ai_preview', 2, 'ai.manager_shift.ask_explain', 'ai.manager_shift.ask_explain.requests', 'request', 'month', 'tenant', 500),
  ('ai_preview', 2, 'ai.manager_catalog.ask_explain', 'ai.manager_catalog.ask_explain.requests', 'request', 'month', 'tenant', 500),
  ('ai_preview', 2, 'ai.manager_ops.ask_explain', 'ai.manager_ops.ask_explain.requests', 'request', 'month', 'tenant', 500);

COMMIT;
