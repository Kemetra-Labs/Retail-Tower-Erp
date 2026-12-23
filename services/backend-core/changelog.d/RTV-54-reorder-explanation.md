### Added
- RTV-54 `[GATED: contract]`: `GET /api/v1/inventory/reorder-suggestions/explanation`
  (`consoleGetReorderExplanation`) says, for one product at one store, whether its recorded stock can be
  trusted (and the reason when it cannot), its cover only when it can, its selling pace, what moved besides
  sales, and the facts that may explain a shortage. Read only, no model, no migration.
  `inventory/reorder-suggestions.yaml` 1.1.0-draft; the list is unchanged.
