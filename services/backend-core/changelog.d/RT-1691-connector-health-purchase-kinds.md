### Added
- RT-1691 `[GATED: contract]`: the connector-health contract `erpnext-connector/connector-health.yaml`
  (1.4.0-draft) adds `purchase_receipt`, `purchase_invoice`, `supplier_payment` and `purchase_return` to
  `acceptedWorkItemKinds` on the heartbeat body and the operator read, and the heartbeat validator accepts them.
  An unknown kind is still a 400. The Connector now advertises all four in its heartbeat (it posts them since
  RT-1692). Backend-Core still emits purchase work items only for a tenant whose purchase posting switch is on,
  and switching it on requires a Connector that reports all four.
