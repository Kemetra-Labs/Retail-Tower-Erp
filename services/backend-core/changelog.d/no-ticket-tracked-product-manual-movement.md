### Changed
- RTV-35 `[GATED: contract]`: a manual stock movement
  (`POST /api/inventory/v1/stores/{storeId}/movements`) of a product tracked by batch now names the
  batch in the new optional `trackingIdentityId`, and the ledger row carries it. Without it the answer
  is 409 `tracking_identity_required`; before, the movement was recorded with no batch. A batch that is
  not the product's, or a batch on an untracked product, is a 400. A product tracked by serial number
  is refused with 409 `serial_movement_not_supported`. Held stock of a batch leaves only through the
  hold's status, where the RTV-29 role rule applies; in another status, a held or recalled batch can only
  be corrected for what it has there (409 `tracking_identity_held`). Once a recall is released, new stock
  of the batch may be added again.
- RTV-35: the immediate stock count (`POST /api/inventory/v1/stores/{storeId}/counts`) refuses a
  tracked product with 409 `count_tracked_product_refused`, as Count Sessions already do.
  `inventory.yaml` 1.29.0-draft; no migration.
