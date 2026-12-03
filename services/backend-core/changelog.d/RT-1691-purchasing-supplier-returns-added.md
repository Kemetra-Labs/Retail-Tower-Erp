### Added
- RT-1691 `[GATED: OpenAPI]` (W10 I-10b, third slice): the Console now serves the returns to a
  supplier of `console-purchasing.openapi.yaml` (list a store's returns, record one), for owner,
  `tenant_admin` and a `store_manager` of the store, so every operation of the contract is
  served. A return names lines of one posted goods receipt of the store (or one recorded while
  purchase posting is still off) and never more than is left to return on each line (422
  `return_exceeds_received`); the receipt is locked first. Each line raises its receipt line's
  returned quantity and writes one outbound `purchase_return` stock movement at the receipt
  line's unit and cost. When posting is on, the return writes its `purchase_return` posting
  intent over the frozen body (the receipt's warehouse and items, and the invoice that billed
  the receipt when there is one) in the same transaction, linked to its movements. List bodies
  of invoices, payments and returns now group their lines without copying. No migration.
