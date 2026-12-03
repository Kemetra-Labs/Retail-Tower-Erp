### Added
- RT-1641 `[GATED]` migration, owner authorization 2026-12-03 (RT-1638 comment 19508): migration
  `0149_ai_preview_catalog` publishes the AI plan catalogue version `ai_preview@1` with
  `ai.manager_sales.ask_explain` and one request meter (month, tenant, 500). It grants nothing:
  every tenant stays default-deny until a platform-admin revision names it. New lab-only
  `lab-fixtures ai-grant` command publishes a trial revision on `ai_preview@1` for an allow-listed
  synthetic tenant through the RT-664 platform service, behind the RT-1309 lab guards, for the
  RT-1638 lab verification. `AiEntitlementGrants.currentRevision` and an `ai-entitlements` port
  (`index.ts`) support it.
