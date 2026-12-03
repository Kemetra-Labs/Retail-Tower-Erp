### Added
- RT-1691 `[GATED: migration, OpenAPI]` (W10 I-10b, owner decision on RT-1686, Mediate): the
  first purchasing slice. Migration `0154_purchasing` adds the ten FORCE RLS purchasing tables
  (suppliers, goods receipts, supplier invoices, supplier payments, returns to a supplier, the
  per-tenant purchase posting switch), the four purchase posting kinds on
  `erpnext_posting_status` (a null store only for an invoice or a payment) and the
  `purchase_receipt` / `purchase_return` stock event types; `0155` adds the unique purchase
  posting key (`CREATE INDEX CONCURRENTLY`). Run
  `docs/operations/sql/purchasing-domain-grants.sql` in deploy step 2. The Console now serves
  the supplier operations (list, read, create, edit with the optimistic version, one active
  supplier per name) and the goods-receipt operations (list, read, record) of
  `console-purchasing.openapi.yaml`. Recording a receipt writes, in one transaction, the
  receipt, one inbound stock movement per line and the audit row, plus the `purchase_receipt`
  posting intent with the ERP item and warehouse references frozen when purchase posting is on
  for the tenant. Posting is off by default (`posting: not_enabled`), and Backend-Core does not
  offer purchase work items on the posting feed yet. The invoice, payment and return
  operations stay contract-only until their slices land.
