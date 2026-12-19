### Changed
- RT-1485 (pricing bundle B): the sell path now follows the tenant's `tenant_pricing_authority`
  row (spec 044 §6.1). `legacy` and `cutover_in_progress` serve the Tenant ⊕ Store Override
  price unchanged; `pricing` serves the Pricing resolver's price (head revision, sell unit
  `each`) on the POS read-down, the console catalog `storeView`, the POS availability sellable
  set and the Offer Pack currency, with unpriced products excluded and no legacy fallback. A
  missing authority row fails those reads closed (500). The read-down cursor carries the served
  pricing state, so an authority flip, a publish or a passed scheduled-price boundary makes the
  next delta read answer `snapshot_required`. No tenant is flipped by this change.
