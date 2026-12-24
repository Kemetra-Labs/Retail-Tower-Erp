### Fixed
- RTV-43: a finding is settled by a later count that has no snapshot (from before
  migration 0146) when that count knew the movement at its cut.
- RTV-43: a return of another product on the same sale no longer keeps a finding
  open, and a void or return that has no ERPNext work item yet does.
- RTV-43: a late sale with a fractional quantity that was returned in full before
  the count is no longer recorded as a finding of 0.0001.
