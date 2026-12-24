### Added
- RTV-58: the eight support access operations are served. Support staff ask a shop's owner for
  access; the owner approves it for 1, 4 or 24 hours, declines it or stops it. They record the
  permission only: what staff can open does not change. Without migrations 0170 and 0171 or the
  hand-run grants they answer 503. Suspending or deleting a tenant ends its open grants. In
  `SUPPORT_ACCESS_MODE=report`, `support_access_request_total` gains a `grant` label.
