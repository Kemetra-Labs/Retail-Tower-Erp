### Added
- RTV-172 `[GATED: contract]`: the connector-health contract `erpnext-connector/connector-health.yaml`
  (1.8.0-draft) adds `drawer_cash` and `stock_write_off` to `acceptedWorkItemKinds`, and the heartbeat
  validator accepts them. The ERPNext Connector reports `drawer_cash` only on a site that holds its drawer
  cash write identity. Both kinds stay switched off. Deploy Backend-Core before the Connector.
