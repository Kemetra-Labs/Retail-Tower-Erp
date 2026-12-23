### Added
- RTV-19 A2 (spec 044 §7.2, §7.3, §5.2): for a tenant on `pricing` authority, the catalogue read-down
  lists active products without a current price (`unpriced_items`, `unpriced_row`) and refuses a device
  without `X-Pos-Pricing-Capable: 1` with `409 pos_upgrade_required`. Every authority change forces one
  `snapshot_required`, a `legacy` cursor held across a cutover and its rollback included. The shadow and
  the equivalence sweep also check each equal pair of an active Store against the pricing projection its
  tills would receive; a miss blocks a cutover. Every tenant is on `legacy`, where the responses are unchanged.
