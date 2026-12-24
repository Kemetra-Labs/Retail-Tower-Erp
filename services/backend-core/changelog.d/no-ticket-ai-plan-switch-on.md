### Added
- Jira RTV-62 `[GATED: migration]`, owner authorization 2026-12-23 (RTV-62 comment 20807): migration
  `0166_ai_preview_catalog_v2` publishes the AI plan catalogue version `ai_preview@2` with the Sales, Shifts,
  Catalogue and Operations Asks, one request meter each (month, tenant, 500). It grants nothing: every tenant stays
  default-deny. New operator command `node dist/cli/ai-plan.js show|grant|revoke` gives one shop that plan until an
  end date (at most 92 days) or takes it away at once, through the RT-664 platform service (platform-admin actor,
  reason, audit row). Runbook: `docs/operations/ai-switch-on.md`.
