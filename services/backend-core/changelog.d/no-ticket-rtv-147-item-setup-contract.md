### Added
- RTV-147 `[GATED: OpenAPI]`: contract for giving a product its ERPNext Item. New
  `erpnext-connector/item-setup-feed.yaml` (1.0.0-draft): the Connector pulls one request per tenant, to look for
  Items (`look`, no write) or to create the missing ones (`create`), and reports one result per product. Backend-Core
  decides what a match means; an existing Item is never changed. Contract only: no route, migration or consumer change.
