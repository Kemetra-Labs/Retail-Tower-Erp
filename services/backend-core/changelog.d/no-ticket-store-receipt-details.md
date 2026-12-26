### Added
- RTV-166 `[GATED]`: the shop name, address and tax registration id printed on receipts are kept per store
  (contract `store-receipt-details.openapi.yaml`, migration 0200). The Console reads and saves them, and a till
  reads its own store's. Every save is an immutable revision with an audit row.
