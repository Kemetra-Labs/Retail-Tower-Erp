### Added
- RT-1691 `[GATED: OpenAPI]` (W10 I-10b, second slice): the Console now serves the supplier
  invoice operations (list with supplier and payment-state filters, read, record) and the
  supplier payment operations (list, record) of `console-purchasing.openapi.yaml`, for owner
  and `tenant_admin`. An invoice either bills earlier goods receipts of its supplier, in full
  and once (`basis: receipts`), or receives and bills in one document at a store
  (`basis: direct`, with one inbound stock movement per line). A payment settles posted
  invoices of its supplier (`cash` from a store, `bank_transfer` without one), and its
  allocations raise each invoice's paid amount. A receipt or an invoice is settled for billing
  or payment once posted, or while purchase posting is still off for the tenant. When posting
  is on, each record writes its `purchase_invoice` or `supplier_payment` posting intent over the
  frozen body in the same transaction. The tenant VAT switch (RT-1694) is not served yet, so
  `vatApplies: true` is 422 `vat_not_registered`. Returns stay contract-only. No migration.
