### Added
- RTV-90 (RTV-31 slice 2b-1) `[GATED: migration, contract]`: a failed opening balance batch can be corrected after one
  of its parts has posted. Backend-Core asks ERPNext with each supplier balance reading which opening documents it holds
  (`erpnext-connector/supplier-balance-feed.yaml` 1.2.0-draft, migration 0189), keeps the stock parts that are still
  there and sends only the rest of the new file. `console-books-cutover.openapi.yaml` 1.4.0-draft adds `recovery` to the
  read and the refusals `opening_look_needed`, `opening_documents_unsettled`, `opening_posted_part_changed` and
  `opening_item_repeated`. The posting repair now also offers an opening part again that ended
  `reconciliation_required` (`erpnext-reconciliation/reconciliation.yaml` 1.10.0-draft). Until the Connector answers,
  no failed batch can be replaced. Lab and synthetic tenants only.
