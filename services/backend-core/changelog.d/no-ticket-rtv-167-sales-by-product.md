### Added
- RTV-167 `[GATED: contract]`: what was sold by product, with totals by payment type. New
  `console-sales-by-product.openapi.yaml` 1.0.0-draft (`consoleGetSalesByProduct`): for one store or
  every store in the caller's scope over at most 31 business days, the quantity and net value of each
  product and unit (voided sales left out, returns taken off on their own day), in pages, with the
  money received and given back by payment type. Read only; no migration.
