### Fixed
- RTV-43: a later count now settles a late event correctly when the old count has no
  snapshot, when another product of the same sale was returned, and while a void or
  return still waits for ERPNext. A sale returned in full no longer leaves a residue.
