### Added
- RT-1703 `[GATED: contract]`, W10 RT-1684 slice I-b (lab and synthetic tenants only, RT-1684 comment
  19798): the connector-health contract `erpnext-connector/connector-health.yaml` (1.5.0-draft) adds
  `opening_stock` and `opening_ledger` to `acceptedWorkItemKinds` on the heartbeat body and the operator
  read, and the heartbeat validator accepts them. An unknown kind is still a 400. The ERPNext Connector
  reports them only on a site that holds its opening write identity (`RT Opening Writer`, created by the
  provisioner with the least role set). Backend-Core still emits neither kind until RT-1702.
