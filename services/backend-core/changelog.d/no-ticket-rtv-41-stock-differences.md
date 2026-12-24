### Changed
- RTV-41 `[GATED: contract]`: a stock reconciliation result now carries the product's name, both quantities and their
  difference, and says `pending_covered_by_count` when ERPNext differs by exactly the movements it has yet to book that
  a count already took in (the amount fits; the cause is not proven). A
  count review line says what approving it is expected to change in ERPNext (`erpChange`).
