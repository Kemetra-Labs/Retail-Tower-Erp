### Added
- RTV-111 `[GATED: contract]`: the ERPNext posting feed (1.24.0-draft) defines the kind
  `drawer_cash`, one Journal Entry for each cash movement of a shift and for each cash
  shortage or surplus at close. Contract only: Backend-Core does not emit it, and the
  Connector does not report it in its heartbeat.
