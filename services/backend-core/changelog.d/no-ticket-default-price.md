### Added
- RTV-124 `[GATED]`, owner authorization 2026-12-24: an owner or tenant admin
  with access to every store can set a product's default price in the console
  while the tenant is on legacy pricing (`consoleSetProductDefaultPrice`,
  `catalog/console-catalog.yaml` 1.3.0-draft). Audited as
  `catalog.product.price.set`; no `price_history` row. Refused during and after
  a move to Pricing.
