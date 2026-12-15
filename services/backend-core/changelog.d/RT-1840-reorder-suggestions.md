### Added
- RT-1840 `[GATED]`, owner delegation of 2026-12-15 (RT-1824 c20477, RT-1840
  c20480): `consoleListReorderSuggestions`
  (`GET /api/v1/inventory/reorder-suggestions`, new contract
  `inventory/reorder-suggestions.yaml` `1.0.0-draft`), a read-only,
  deterministic reorder proposal per (store, product) for human review.
  Velocity over the 28 complete store-local days ending yesterday (divided by
  the days actually covered for a young store or a recent sale-effects
  activation), voided sales excluded, returns netted, other-unit lines counted
  and never summed; days of cover; a suggested quantity
  `max(0, ceil(velocity x target) - on hand - inbound in transit)` in SQL
  `numeric`; lost demand shown beside the velocity, never added to it. Same
  auth, store scope, non-disclosing 404 and rate-limit class
  (`expensiveRead`) as the low-stock read; not audited. Facts are read through
  their owners' ports: a new inverted port `INVENTORY_SALES_HISTORY` (sales
  implements it), a new `stockHoldingStoreProfiles` method on
  `INVENTORY_STORE_DIRECTORY`, and two catalog reads. No migration, no index,
  no write, no ML, never ERPNext.
