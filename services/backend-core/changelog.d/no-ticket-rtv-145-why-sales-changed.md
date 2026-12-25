### Added
- RTV-145 `[GATED: contract]`, owner approval 2026-12-24 (slices 1 and 2): why a branch's sales
  changed, built switched off. New `console-sales-change.openapi.yaml` 1.0.0-draft
  (`consoleGetSalesChange`): one store's receipts, average receipt, days, products and categories
  against the period before, and how much of the change each part explains.
  `console-sales-by-store` gains the optional `salesChangeAvailable`. No migration. The read answers
  404 unless `CONSOLE_SALES_CHANGE_ENABLED=true`.
