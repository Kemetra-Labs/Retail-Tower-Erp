### Added
- RT-1667 `[GATED: OpenAPI]` (RT-1642 slices b + c): the Manager Ops Ask/Explain "sync doctor",
  `POST /api/v1/ai/manager-ops/explain` (`consoleExplainOps`, new contract
  `ai-manager-ops-explain.openapi.yaml` 1.0.0-draft). A Tier-0 deterministic feature
  `ai.manager_ops.ask_explain` on the AI Gateway: six templates (OPS-01..06) over the existing
  sync-ops, sale-sync, quarantine and console sale reads, read-only, cited, with the first failing
  boundary of a named sale. Owner and tenant_admin only; a store outside the caller's scope is the
  non-disclosing 404 before any read or charge. No migration: the plan catalogue grants no AI
  feature, so production answers `unavailable / not_entitled` until a later gated grant.
