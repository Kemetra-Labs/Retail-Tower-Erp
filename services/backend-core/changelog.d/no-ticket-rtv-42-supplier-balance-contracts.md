### Added
- RTV-42 `[GATED: OpenAPI]`: contracts for reading supplier debt from ERPNext and
  for using supplier credit. New `erpnext-connector/supplier-balance-feed.yaml`
  (1.0.0-draft): the Connector pulls one wanted reading per tenant and reports
  open and cancelled documents and each supplier's Payment Ledger total, or a
  typed failure. `erpnext-connector/posting-feed.yaml` 1.22.0-draft adds the
  optional `credits` of a supplier payment (allocations less credits equal the
  money paid; left out when there are none). `console-purchasing.openapi.yaml`
  1.1.0-draft adds invoice and supplier balances, the state of the reading, the
  request for a new one, payment credits, and typed refusals that say why a
  payment was refused and what to wait for. Contract only: no runtime, route,
  migration or consumer change; purchase posting stays off.
