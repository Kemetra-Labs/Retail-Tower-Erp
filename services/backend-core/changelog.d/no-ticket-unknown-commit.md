### Fixed
- RTV-76: when the connection to the database breaks just as a write is committed, the same
  request sent again no longer records it a second time. It answers 425 until the claim on its
  key expires, as it already does after a crash. Covers the writes of stock or money that
  cannot recognise their own first run: manual stock movements, immediate counts, write-offs,
  goods receipts, supplier payments, supplier returns, goods received from a transfer, and
  issuing vouchers.
