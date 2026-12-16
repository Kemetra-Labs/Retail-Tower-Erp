### Added
- RT-1842 `[GATED: contract]` (owner delegation 2026-12-15, recorded on RT-1842; RT-50 B1
  decided 2026-12-15): `listInventorySafetyFindings` emits the reserved `expiring_lot`
  finding (warning). One per tracking identity, store and stocking unit whose `sellable`
  quantity is positive while its expiry date is from the store's local business date
  through that date plus a fixed 30 days, both inclusive; the expiry day is expiring, never
  expired. Same store scope, grain and business date as `expired_lot_sellable`, listed
  after every critical finding. Inventory contract 1.25.0-draft (descriptions only; the
  `ExpiringLotFinding` schema is unchanged). No migration.
