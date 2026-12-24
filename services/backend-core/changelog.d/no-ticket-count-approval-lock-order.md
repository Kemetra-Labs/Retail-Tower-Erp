### Fixed
- RTV-63: approving a stock count no longer fails with a database deadlock when
  tracked selling is switched on for the tenant at the same moment. The approval
  now takes the posting feed lock before the settings lock, like the switch.
