### Changed
- RTV-42 `[GATED: migration]`: what is owed to a supplier now comes from ERPNext. Backend-Core serves
  `erpnext-connector/supplier-balance-feed.yaml` and keeps only the latest reading (migration 0165). An
  invoice that was sent to ERPNext is paid only against a reading at most 15 minutes old, up to what ERPNext
  says is owed less the payments still on their way; returns therefore lower the debt, and a payment
  ERPNext refused no longer counts as paid. A refusal says why and what is under way. A payment may use
  supplier credit. A return waits on the posting feed for the payments of its invoice. Switching purchase
  posting on also needs a recent reading. Run `docs/operations/sql/supplier-balance-domain-grants.sql` before
  the new image. Purchase posting stays off for every tenant, and documents that never went to ERPNext work
  as before.
