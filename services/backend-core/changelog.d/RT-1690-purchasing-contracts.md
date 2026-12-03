### Added
- RT-1690 `[GATED: OpenAPI]`, W10 I-10a (Epic RT-1653; owner decision RT-1686,
  Mediate; plan Confluence 105381890): contract-only OpenAPI for the cost side
  of the books. `console-purchasing.openapi.yaml` (1.0.0-draft) lists, creates
  and edits suppliers, and records goods receipts, supplier invoices (billing
  receipts, or `direct` with stock), supplier payments allocated to invoices and
  returns to a supplier, each with its ERPNext posting state; exact-decimal
  money and quantities, Tenant Catalog products only, the non-disclosing 404 and
  idempotent audited writes. `erpnext-connector/posting-feed.yaml` 1.18.0-draft
  RESERVES the work-item kinds `purchase_receipt`, `purchase_invoice`,
  `supplier_payment` and `purchase_return` (flat strict shapes, referenced by
  nothing; `PostingWorkItem.kind` unchanged; Backend-Core must not emit them).
  No runtime, route, migration or consumer change; runtimes are RT-1691 and
  RT-1692.
