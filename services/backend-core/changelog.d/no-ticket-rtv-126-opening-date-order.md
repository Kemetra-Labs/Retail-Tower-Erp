### Changed
- RTV-126: documents that waited for a shop's opening now reach ERPNext in the order of their own dates, not the order
  they were recorded. A sale, count or departure of a product a branch did not hold at the opening waits for the
  document that first brings it there. A sale, count or departure that ERPNext answers for good now releases whatever
  waited for it.
