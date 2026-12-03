### Added
- RT-1691 (W10 I-10b, fourth slice): purchase documents reach the ERP posting feed. With purchase
  posting on for the tenant, the Connector pull offers each pending `purchase_receipt`,
  `purchase_invoice`, `supplier_payment` and `purchase_return` posting as its own work item
  (posting-feed.yaml 1.19.0-draft), carrying the document's frozen body under its one body key,
  rebuilt from the document's rows and checked against the stored `payloadHash`. A row whose body
  drifted, or whose document is not visible, is never offered: it is re-offered under the retry
  budget and dead-lettered visibly. Each intent is now written over the body read back from the
  frozen rows, so emission and the feed share one builder. A `posted` ack confirms the document's
  stock effects through the existing effect transitions.
- The tenant purchase posting switch (`PurchasePostingActivationService`, runtime only; no HTTP
  operation, as the shipment-transfer switch). Off to on fails closed until the Connector's
  heartbeat is fresh, lists all four purchase kinds and reports a fresh verified back-dated stock
  role, and while any purchase document was recorded with posting off (nothing back-fills those in
  this version). On to off is refused while a purchase posting is still open. Each change is
  audited (`purchasing.posting.update`). Purchase records read the switch under a shared tenant
  lock that the switch writer takes exclusively. No migration, no contract change.
