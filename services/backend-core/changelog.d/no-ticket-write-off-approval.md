### Added
- RTV-28 `[GATED: contract, migration]`: a write-off needs a second person unless the tenant's limit lets it pass.
  Write-off requests of 1 to 100 lines can be recorded, listed, approved, rejected and cancelled
  (`/api/inventory/v1/stores/{storeId}/write-off-requests`, `/api/inventory/v1/write-off-requests`); a request within
  the limit takes the stock at once, any other only at the approval. The person who recorded a request never approves it, damaged, expired and held goods need an owner or
  tenant admin on one side, and a request expires after 30 days. An approval is refused when the goods were counted or
  moved after the request, and asks for a confirmation when another write-off may already include the loss.
  `/api/inventory/v1/settings/write-off-limit` reads and changes the limit; only the tenant's owner changes it, never
  Retail Tower staff. Every write-off leaves a record of its value, its limit and who approved it.
  `inventory.yaml` 1.34.0-draft; migration 0167; grants in
  `docs/operations/sql/write-off-approvals-domain-grants.sql`.
