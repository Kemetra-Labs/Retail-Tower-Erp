### Added
- RTV-59 `[GATED: migration]`: Backend-Core serves purchase orders (migration 0168), off for every tenant.
  An order records what a store asked a supplier for and what is still on the way. A goods receipt may name
  its order; goods beyond the order must be accepted on the receipt. An order moves no stock, creates no debt
  and is not sent to ERPNext. Run `docs/operations/sql/purchase-orders-domain-grants.sql` before the new API boots.
