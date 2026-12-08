### Added
- RT-1694 `[GATED: contract]`, owner delegation 2026-12-03: the provisioning feed offers `tenant.vat.apply`
  (provisioning-feed.yaml 1.3.0-draft, now in `RequestKind`). Before each pull a reconcile creates one request
  for a provisioned or adopted site whose latest VAT revision no request carried, routed to that site's host,
  and cancels an open request a newer revision supersedes. `claimed`, `erp_configured`, `verified` records
  `succeeded`. Off unless the deployment sets `RT_VAT_APPLY_ENABLED=true`, which is switched on only after a
  provisioner with the handler is deployed on the ERP host.
