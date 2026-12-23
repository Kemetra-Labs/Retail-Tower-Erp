### Added
- RTV-20 slice B1 (contract only, no runtime): the POS pricing contract wave. New
  `pricing/pos-pricing.yaml` 1.0.0-draft (manifest, snapshot, acks and clock
  incidents, with `contentHash` golden vectors). `catalog/read-down.yaml`
  1.3.0-draft adds the `X-Pos-Pricing-Capable` header, `409
  pos_upgrade_required` and price-less rows for a tenant on `pricing`.
  `pos-sales/sales.yaml` 1.33.0-draft adds the optional `pricingCapture` and
  `pricingContext`. `pricing/price-change-sets.yaml` 1.1.0-draft adds the
  `critical` flag on emergency sets. `stores.openapi.yaml` 1.7.0-draft adds
  `409 pricing_authority_blocks_timezone_change`. Nothing changes for a tenant
  on `legacy` authority, which is every tenant today.
