### Fixed
- RTV-107: a till sale lowers stock when the product's stock was recorded under another name for
  one piece (`each`, `ea`, `piece`, `pcs`, `pc`, `unit`, `nos`, `قطعة`, `قطعه`). The till always
  sends `unit`, so such a sale was accepted but wrote no stock movement. The movement is written
  in the product's own unit, and the reorder advice counts these sales too. A carton or a
  kilogram is still skipped. Sales skipped before this change stay skipped, and so do their
  voids and returns: count those products, and count again if such a sale is voided or returned
  after the count. When updating, let waiting sales finish processing first: a sale voided by one
  version and processed by the other can leave a wrong stock figure. Narrows RT-427 owner
  decision 2.
- RTV-107: a write-off of stock kept in `قطعة` or `قطعه` now has a known value, like the other
  names for one piece. Under a write-off limit above zero it no longer always waits for a second
  person.
