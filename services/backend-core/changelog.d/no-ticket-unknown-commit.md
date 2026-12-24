### Fixed
- RTV-76: when the connection to the database breaks just as a write is committed, the same
  request sent again no longer records it a second time. It answers 425 until the claim on its
  key expires, as it already does after a crash. Covers manual stock movements, immediate
  counts, write-offs, goods receipts, supplier payments, supplier returns and goods received
  from a transfer. Other routes find their own first run and are unchanged.
