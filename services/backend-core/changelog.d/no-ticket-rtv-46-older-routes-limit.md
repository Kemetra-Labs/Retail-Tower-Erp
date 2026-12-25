### Changed
- RTV-46 `[GATED: contract]`: the older return and close operations now hold the write-off
  limit too. `consoleCreateSupplierReturn` and a short `closeShipmentTransfer` record only
  what the tenant's limit lets one person do; anything else is 409
  `adjustment_approval_required`. At the starting limit (zero) that is every supplier
  return and every short close. Retail Tower staff can't close a transfer short alone;
  they can still record a return alone when a shop set "no limit".
  `console-purchasing.openapi.yaml` 1.5.0-draft, `inventory/inventory.yaml` 1.46.0-draft.
  No migration.
- A return on the older route now counts what waiting requests want to return of the same
  receipt line.
- Deploy: only after the Admin Console that asks for approval (the RTV-46 release) is live;
  an older Console can't ask for the second person.
