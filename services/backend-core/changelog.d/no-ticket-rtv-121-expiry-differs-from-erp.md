### Changed

- **RTV-121 (inventory contract 1.45.0-draft): the two systems' dates are shown and limited.** The safety findings
  gain the check `expiry_differs_from_erp`, with the batch code and both dates. Correcting an
  expiry to a later date than ERPNext last reported is refused with 409
  `expiry_later_than_erp`: correct it in ERPNext first, then start a stock run or wait for the
  next one.
