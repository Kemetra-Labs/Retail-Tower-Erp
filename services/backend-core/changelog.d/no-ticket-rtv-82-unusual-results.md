### Added
- RTV-82 `[GATED: contract]`, owner authorization 2026-12-24 (build steps 10 to 17): new read
  `consoleListUnusualResults` (`GET /api/v1/unusual-results`, `console-unusual-results.openapi.yaml`
  1.0.0-draft). It lists the stores whose last full local day is out of pattern against the same
  weekday in the past 8 weeks, with the compared figures. A fixed rule, no model. No migration.
