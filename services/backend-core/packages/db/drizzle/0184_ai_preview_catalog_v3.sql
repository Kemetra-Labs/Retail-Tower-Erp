-- 0184_ai_preview_catalog_v3.sql
--
-- Jira RTV-74. Publishes the AI plan catalogue version `ai_preview@3`: the four Asks of `ai_preview@2` (0166)
-- plus `ai.manager_stock.ask_explain`, one request meter each.
-- `[GATED: migration]`. Applying it to a lab or live database is a separate step.
--
-- WHY A NEW VERSION: a published version is sealed (0055 `ai_plan_catalog_version_open`). A revision that names
-- version 1 or 2 keeps exactly what it had.
--
-- WHAT IT DOES NOT DO: it grants nothing. Every tenant stays default-deny until a platform admin publishes an
-- entitlement revision. Non-commercial preview plan: no price, rate or cost.
--
-- Meters: unit `request`, calendar month, tenant scope, 500 requests per Ask, as in versions 1 and 2. The Asks are
-- Tier 0 (no model), so the limit guards against runaway use, not cost.
--
-- How it is written: as 0166. FORCE RLS and a NOSUPERUSER owner, so the INSERTs run with the platform-admin GUC
-- set LOCAL; the version, its features and its meters are one transaction.
--
-- DATA-LIFECYCLE CLASSIFICATION (§XIV): business configuration. No PII, no free text, no money.
-- Lock impact: three small INSERTs; no table is altered or scanned.
-- Reversal: 0184_ai_preview_catalog_v3.down.sql REFUSES while a revision names `ai_preview@3`.

BEGIN;

SET LOCAL lock_timeout = '2s';

SELECT set_config('app.is_platform_admin', 'true', true);

INSERT INTO ai_plan_catalog (plan_code, catalog_version) VALUES ('ai_preview', 3);

INSERT INTO ai_plan_catalog_features (plan_code, catalog_version, feature_id)
VALUES
  ('ai_preview', 3, 'ai.manager_sales.ask_explain'),
  ('ai_preview', 3, 'ai.manager_shift.ask_explain'),
  ('ai_preview', 3, 'ai.manager_catalog.ask_explain'),
  ('ai_preview', 3, 'ai.manager_ops.ask_explain'),
  ('ai_preview', 3, 'ai.manager_stock.ask_explain');

INSERT INTO ai_plan_catalog_meters
  (plan_code, catalog_version, feature_id, meter, unit, window_kind, meter_scope, limit_value)
VALUES
  ('ai_preview', 3, 'ai.manager_sales.ask_explain', 'ai.manager_sales.ask_explain.requests', 'request', 'month', 'tenant', 500),
  ('ai_preview', 3, 'ai.manager_shift.ask_explain', 'ai.manager_shift.ask_explain.requests', 'request', 'month', 'tenant', 500),
  ('ai_preview', 3, 'ai.manager_catalog.ask_explain', 'ai.manager_catalog.ask_explain.requests', 'request', 'month', 'tenant', 500),
  ('ai_preview', 3, 'ai.manager_ops.ask_explain', 'ai.manager_ops.ask_explain.requests', 'request', 'month', 'tenant', 500),
  ('ai_preview', 3, 'ai.manager_stock.ask_explain', 'ai.manager_stock.ask_explain.requests', 'request', 'month', 'tenant', 500);

COMMIT;
