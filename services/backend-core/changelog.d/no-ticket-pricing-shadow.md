### Added
- RTV-19 (spec 044 §5.1, PR-11 shadow; legacy RT-1485): while a tenant is served by `legacy`, the
  catalogue read-down (snapshot and deltas) compares each served row with the Pricing resolver at
  the same instant and counts every non-equal pair on `pricing_shadow_mismatch_total{class}`
  (`reason_only`, `import_lag`, `blocked_exception`, `unexplained`). A shadow failure is counted on
  `pricing_shadow_failure_total`, rolled back to a savepoint and never fails the read. A tenant never
  imported, or served by `pricing`, is not compared. No change to what the read serves.
