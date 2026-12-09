### Added
- `[GATED: contract]` `[GATED: migration]`, owner decision 2026-12-09 (security audit, "accept and flag"; no Jira
  issue): each discounted line of a first sale capture now records the server's verdict on the till's approver
  claim, `sale_lines.discount_approver_check` (migration 0161, nullable, no backfill): `verified`,
  `inactive_membership`, `not_manager` or `no_store_access` from the current standing of the Transaction Operator
  (`manager_session`) or of the sent `approverUserId` (`cashier_approval`), and `approver_not_sent` when the till
  did not name the approver. The sale is always captured as before; the verdict is never hashed, never accepted
  from the request, frozen at first capture and returned by replays as stored. `pos-sales/sales.yaml`
  1.32.0-draft adds the optional `SaleLineDiscount.approverCheck` to `captureSale` and `readSale`; the sale
  history and console detail are unchanged. An unverified approver also counts
  `sale_discount_approver_unverified_total{reason,authority_source}` with one `sale.discount.approver_unverified`
  warning and no ids. No POS, Console or Connector change.
