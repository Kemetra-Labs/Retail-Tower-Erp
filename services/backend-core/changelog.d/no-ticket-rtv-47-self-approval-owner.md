### Changed
- RTV-47 `[GATED: contract]`, owner decision 2026-12-23: only the merchant's own
  owner switches the "one person may approve their own stock count" exception on
  or off. Retail Tower staff still see it and get 403
  `count_self_approval_owner_only` when they try to change it. A tenant that has
  it on keeps it. `inventory/inventory.yaml` 1.41.0-draft.
