### Added
- RTV-112: a void or return of a credit sale can post to ERPNext as one credit note that lowers the
  payer's debt (posting feed 1.26.0-draft, `reversalOf.receivableAdjustment`). Switched off:
  `ERPNEXT_FEED_CREDIT_REVERSALS_ENABLED`. Switch on after the Connector upgrade, then run
  `docs/operations/sql/sale-credit-reversals-feed-rehead.sql`. Even while switched off, a credit sale
  rejected as `reconciliation_required` now closes its waiting voids and returns the same way.
