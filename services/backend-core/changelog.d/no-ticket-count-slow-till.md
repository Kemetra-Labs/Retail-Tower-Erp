### Fixed
- RTV-57: a new sale from a slow till that arrives between the submit and the
  approval of a stock count, stamped at or before the Count Cut, now skips its
  product (`count_line_movement_unclear`). ERPNext books such a sale before the
  count document, which absorbed it, so ERPNext stayed too high with no warning.
  After approval nothing changes: the sale is still no late finding, because
  Retail Tower's own stock is right, and reconciliation shows the difference.
