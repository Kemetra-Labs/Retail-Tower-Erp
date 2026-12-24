### Added
- RTV-58: staff can restore a shop's lost owner (`owner-recovery.openapi.yaml`): start with a recorded proof, wait 24 or
  72 hours while everyone concerned is told, then invite the new owner. Anyone told can stop it. It answers 503 until
  migration 0175 and the support access grants are in place and the notice sender runs.
### Changed
- RTV-58: a shop's owner approving support access gets 409 `recovery_cooling_off` for 7 days after a lost owner was
  restored, when the request is from a staff member who started or completed that or sent the link used.
