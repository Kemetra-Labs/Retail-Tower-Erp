### Fixed
- RTV-43: a late sale that was processed without a stock movement is now recorded
  as a finding of the approved count. While a finding is not settled, the next
  count of the product is always sent to ERPNext, even when it agrees with Retail
  Tower.
- RTV-43: approving a count waits for a stock decrease of the same product that
  is being written at that moment, so the loss is not taken off twice.
