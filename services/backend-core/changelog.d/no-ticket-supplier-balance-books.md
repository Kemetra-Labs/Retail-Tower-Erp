### Added
- RTV-87 (RTV-31 readiness report, slice 1) `[GATED: migration, contract]`: Backend-Core asks ERPNext two questions with
  each supplier balance reading: does the Company already have live entries, and which fiscal years exist.
  `erpnext-connector/supplier-balance-feed.yaml` 1.1.0-draft adds the optional `includeBooks` and `books`; migration
  0186 adds two nullable columns to `erpnext_supplier_balance_requests`. The books start date uses the answer
  (`console-books-cutover.openapi.yaml` 1.3.0-draft, which also adds the condition `connector_not_single`). Recording a
  start date stays switched off, and a Connector that does not know the new field works as before.
