### Added
- RTV-21: `pricing-cutover`, the operator command that moves one tenant to the new pricing and back
  (spec 044 §6.3, §8.2). Nothing runs it; no tenant is moved. Runbook: `docs/operations/pricing-cutover.md`.
  This release declares pricing support, so the API and worker no longer refuse to start for a tenant that
  is not on `legacy`.
