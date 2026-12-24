### Added
- RTV-64 `[GATED: OpenAPI]`: the Manager Stock Ask/Explain, `POST /api/v1/ai/manager-stock/explain`
  (`consoleExplainStock`, new contract `ai-manager-stock-explain.openapi.yaml` 1.0.0-draft). A Tier-0
  deterministic feature `ai.manager_stock.ask_explain` on the AI Gateway: why one product is running out,
  what to reorder, what is below its reorder level, which figures cannot be trusted and how fresh they are,
  over the existing reorder, explanation and low-stock reads. Every value is cited and copied as returned. A
  figure that cannot be trusted never shows days of cover or a suggested quantity, and "nothing to reorder"
  is never said over one. Writes, blame, medicine substitutes, the money value of stock and forecasts are
  refused before any read or charge. No migration: no plan version holds the feature, so production answers
  `unavailable / not_entitled` until a later gated grant.
