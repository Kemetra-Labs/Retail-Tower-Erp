### Changed
- RTV-20 B6 (spec 044 decision D2): while a tenant's price authority is not `legacy`, `updateStore`
  refuses a time zone change with `409 pricing_authority_blocks_timezone_change`, and the preview
  answers `pricing_authority_blocks_change: true` with `can_apply: false`. Tills then hold prices with
  absolute start times that a zone change would make wrong. Every tenant is on `legacy` today, so
  nothing changes for them.
