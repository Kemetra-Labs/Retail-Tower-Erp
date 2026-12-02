### Changed
- RT-1631 (RT-1446 option C, owner-delegated 2026-12-02): Count Sessions readiness now checks every
  stock-holding store, suspended stores included, as sale-effects activation already does. A Count
  Session could open on a suspended store whose barrier evidence readiness never checked. The Stores
  module names the two rules (stock-holding: not deleted; operating: not deleted and active) and
  inventory reads the stock-holding set through its store-directory port. No contract or migration change.
