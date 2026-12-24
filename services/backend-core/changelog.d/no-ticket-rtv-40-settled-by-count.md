### Changed
- RTV-40 `[GATED: contract]`: stock that already differed from ERPNext when a
  store's sale effects were switched on is no longer reported as in sync. The
  reconciliation shows it as `quantity_divergence` with the reason
  `not_settled_since_switch` until a stock count settles it, and a count of such a
  product is sent to ERPNext even when it agrees with Retail Tower.
  `erpnext-reconciliation/reconciliation.yaml` 1.8.0-draft,
  `inventory/inventory.yaml` 1.33.0-draft.
- A count session whose cut is older than the switch can no longer be submitted or
  approved; cancel it and count again.
- A product that did not move since the switch is now also compared by unit, so it
  can show `uom_mismatch`, as its first sale would have.
- Not covered: batch and serial products cannot be counted yet, so their old
  difference stays, visible only as `switch_difference`.
- Deploy the API before the worker, so a count can settle what the worker reports.
