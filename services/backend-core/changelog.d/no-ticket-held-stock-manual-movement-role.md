### Security
- RTV-29 `[GATED: contract]`: a manual stock movement
  (`POST /api/inventory/v1/stores/{storeId}/movements`) that takes stock out of `quality_hold` or
  `recall_hold` is now limited to owner and tenant_admin (or a platform-admin session), as a status move out of a hold already
  was. A store_manager gets the existing `403 sensitive_move_forbidden` and nothing is recorded.
  Adding stock and every other status are unchanged.
  `inventory.yaml` 1.27.0-draft; no schema shape change and no migration.
