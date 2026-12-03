### Added
- RT-1649: `inventory-effects anchor-store --tenant <uuid> --store <uuid> --actor <uuid> [--dry-run]`
  takes the Inventory Anchor of ONE store added after the tenant's sale effects were activated
  (`anchorStoreAfterActivation`). `activate` refuses `already_active` once a tenant is on, so such a
  store had no anchor, got no ERPNext stock import run and blocked the Count Cut. Same lock and store
  preconditions as activation; it also refuses `not_active`, `store_not_found`, `already_anchored` and
  `store_has_movements` (a store that already moved would count its sales twice). No migration, no
  API or contract change.
