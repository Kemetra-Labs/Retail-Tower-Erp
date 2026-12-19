### Security
- RTV-15 (successor of RT-1439) `[GATED: contract]`, owner decision 2026-12-19: the legacy
  `DELETE /api/v1/stores/{store_id}` (`softDeleteStore`) is retired. It let a `tenant_admin`, or a
  platform admin without a re-authentication grant, delete a store, bypassing the owner-only rule,
  re-authentication, reason and preview of `consoleDeleteStore`. Every caller it admits is now
  refused with 403 `store_deletion_use_console_endpoint`, and nothing is deleted. `stores.openapi.yaml`
  1.6.0-draft marks the operation `deprecated`. No shipped consumer called it.
