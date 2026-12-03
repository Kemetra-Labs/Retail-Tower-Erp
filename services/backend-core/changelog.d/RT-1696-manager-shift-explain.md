### Added
- RT-1696 `[GATED: OpenAPI]` (RT-1643 amendment, AI-WS05C S04): the Manager Shift & Cash
  Ask/Explain, `POST /api/v1/ai/manager-shift/explain` (`consoleExplainShift`, new contract
  `ai-manager-shift-explain.openapi.yaml` 1.0.0-draft). A Tier-0 deterministic feature
  `ai.manager_shift.ask_explain` on the AI Gateway: templates T-S1..T-S8 over the existing shift-close
  and open-shift reads, explain-only and cited. Variances are shown signed exactly as recorded, never
  summed, counted or compared; nobody is ever named, and free-text reasons and notes never leave the
  reads. Owner, tenant_admin and store_manager; open shifts only for all-store owner / tenant_admin. A
  store or shift outside the caller's scope is the non-disclosing 404, and misconduct attribution,
  write actions and forecasts are refused before any read or charge. T-S7 (the current limit) stays
  disabled until the policy reads declare `asOf`. No migration: the plan catalogue grants no AI
  feature, so production answers `unavailable / not_entitled` until a later gated grant.
