### Added
- RT-1689 `[GATED: OpenAPI]` (RT-1644 amendment, AI-WS05C S09): the Manager Catalog Quality
  Ask/Explain, `POST /api/v1/ai/manager-catalog/explain` (`consoleExplainCatalogQuality`, new
  contract `ai-manager-catalog-explain.openapi.yaml` 1.0.0-draft). A Tier-0 deterministic feature
  `ai.manager_catalog.ask_explain` on the AI Gateway: nine templates (C-01..C-09) over the existing
  catalog-import, unknown-items and product-reconciliation reads, explain-only and cited, with
  cleanup candidates given only as Console links the caller's role can open. Owner, tenant_admin and
  store_manager (unknown items only); a store outside the caller's scope is the non-disclosing 404
  before any read or charge, and every catalog write request is refused. No migration: the plan
  catalogue grants no AI feature, so production answers `unavailable / not_entitled` until a later
  gated grant.
