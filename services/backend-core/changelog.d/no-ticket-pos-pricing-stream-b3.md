### Added
- RTV-20 slice B3 `[GATED: contract]`: the POS pricing stream now has a runtime.
  `GET /api/pos/v1/pricing/manifest`, `GET .../snapshot`, `POST .../acks` and
  `POST .../clock-incidents` serve one Store's resolved prices, past, current and
  scheduled, to its own till. The manifest says whether prices are still
  `legacy`, which every tenant is, so no till changes the price it sells at.
  Emergency Change Sets accept `critical`, which marks the revision `urgent` for
  tills and keeps the second approver. A stretch no price can be resolved for is
  served as a gap, logged, and counted in `pricing_projection_error_total{reason}`.
