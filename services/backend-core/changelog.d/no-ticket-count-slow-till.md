### Fixed
- RTV-57: a new sale from a slow till that arrives between the submit and the
  approval of a stock count, stamped at or before the Count Cut, now skips its
  product (`count_line_movement_unclear`). ERPNext books such a sale before the
  count document, which absorbed it, so ERPNext stayed too high with no warning.
  A sale that arrives after the approval is handled as before: stock
  reconciliation shows the difference, and ERPNext cannot be corrected by a new
  count until RTV-32.
