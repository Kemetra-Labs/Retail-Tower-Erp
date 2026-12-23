### Changed

- **RTV-36: how a cancelled batch row is reported by the ERP stock import.**
  `erpnext-connector/stock-import.yaml` stays 1.1.0-draft: wording only, no field, type
  or pattern change. ERPNext v16 clears a ledger row's Serial and Batch Bundle when the
  voucher is cancelled. The contract now says that the connector reads such a row
  through the cancelled bundle, so it keeps its `entryIndex`, Batch and quantity and its
  reverse pairs with it, and that a row whose bundle cannot be told for certain is
  reported with its own ledger quantity and no guessed Batch. The rule for an untracked
  Stock Reconciliation row is limited to Items without batch or serial tracking. No
  Backend-Core code changes.
