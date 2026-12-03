-- 0150_ai_preview_catalog.sql
--
-- RT-1641 (W8): publishes the AI plan catalogue version `ai_preview@1`, the
-- first version that includes an AI feature: `ai.manager_sales.ask_explain`
-- (RT-1539, Tier-0 `deterministic_no_model`) with exactly one request meter.
-- [GATED] migration, owner-authorized 2026-12-03 (RT-1638 comment 19508,
-- "do all what is needed"; issue RT-1641). Applying it to a lab or live
-- database is a separate step.
--
-- WHAT IT DOES NOT DO: it grants nothing to anyone. A catalogue version is only
-- a menu; a tenant reaches it only through a platform-admin entitlement revision
-- (RT-664 `AiEntitlementGrants`, AD-AI-ENT-001 D-2). Every tenant stays on its
-- current revision (none, or `core@1`, which still has no feature), so
-- production stays default-deny. `ai_preview` is a non-commercial preview
-- plan, not a priced plan: no price, rate or cost column exists (RT-663 scope).
-- Its first use is the lab-only grant to an allow-listed synthetic tenant
-- (`lab-fixtures ai-grant`, RT-1641) for the RT-1638 lab verification.
--
-- The meter: unit `request`, a calendar-month window, tenant scope, 500
-- requests. Tier-0 settles one request unit per success (RT-1542,
-- AD-AI-ENT-001 rule of 2026-11-20). The meter name matches the feature
-- (`ai.manager_sales.ask_explain.requests`).
--
-- How it is written (0055 header): the catalogue is FORCE RLS and the
-- migration owner is not a superuser, so the INSERTs run with the
-- platform-admin GUC set LOCAL. The 0055 `ai_plan_catalog_version_open`
-- trigger requires the version, its features and its meters in ONE
-- transaction and outside a SAVEPOINT; this file is one transaction.
--
-- Source-of-truth artifacts:
--   - services/backend-core/apps/api/src/ai/manager-sales/msx.constants.ts
--     (MSX_FEATURE_ID)
--   - packages/db/__tests__/migration/0150-ai-preview-catalog.spec.ts
--
-- ---------------------------------------------------------------------------
-- DATA-LIFECYCLE CLASSIFICATION (SI-012 / §XIV)
-- ---------------------------------------------------------------------------
-- BUSINESS-CONFIGURATION: a plan code, a version, a feature id and one meter.
-- No PII, no free text, no money. Kept for the life of the catalogue
-- (append-only).
--
-- Lock impact: three small INSERTs into the catalogue tables; no table is
-- altered or scanned. Expected well under a second.

BEGIN;

SET LOCAL lock_timeout = '2s';

SELECT set_config('app.is_platform_admin', 'true', true);

INSERT INTO ai_plan_catalog (plan_code, catalog_version) VALUES ('ai_preview', 1);

INSERT INTO ai_plan_catalog_features (plan_code, catalog_version, feature_id)
VALUES ('ai_preview', 1, 'ai.manager_sales.ask_explain');

INSERT INTO ai_plan_catalog_meters
  (plan_code, catalog_version, feature_id, meter, unit, window_kind, meter_scope, limit_value)
VALUES
  ('ai_preview', 1, 'ai.manager_sales.ask_explain', 'ai.manager_sales.ask_explain.requests',
   'request', 'month', 'tenant', 500);

COMMIT;
