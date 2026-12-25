### Added
- RTV-147 `[GATED: OpenAPI, migration]`: the server side of giving a product its ERPNext Item, switched off. Migration
  0192 (the setting, the requests and one state per product; grants in `item-setup-domain-grants.sql`), the routes of
  `erpnext-connector/item-setup-feed.yaml`, and the new `console-item-setup.openapi.yaml` (1.0.0-draft): the owner starts
  or stops a check, sees where each product stands, asks again and chooses a missing unit; only a platform admin approves
  creation. A link made this way has the source `created` (`catalog/erpnext-item-map.yaml` 1.4.0-draft).
  The Console is pinned to that and names it.
