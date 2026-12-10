### Fixed
- RT-1766: the console sales list matches `sale_number` and `sync_status` in SQL
  (reusing the sale-history `receipt_sale_number` predicate) instead of reading
  the newest 500 sales of the range and filtering them in JS, so a receipt older
  than 500 newer sales is found on page 1. The derived filters (`voided`,
  `return_state`, `erp_posting_state`) keep the bounded scan. No contract change.
