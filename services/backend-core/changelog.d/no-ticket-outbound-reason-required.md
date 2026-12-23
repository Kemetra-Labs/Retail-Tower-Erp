### Changed
- RTV-23 `[GATED: contract]`: a manual `outbound` stock movement
  (`POST /api/inventory/v1/stores/{storeId}/movements`) with a missing or blank `reason` is now
  refused with the existing 400, as an `adjustment` already was, so a write-off always says why.
  `inbound` is unchanged, and so are movements already recorded without a reason.
  `inventory.yaml` 1.26.0-draft; no schema shape change and no migration.
