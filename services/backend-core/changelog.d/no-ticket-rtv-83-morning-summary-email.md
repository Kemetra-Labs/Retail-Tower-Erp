### Added
- RTV-83 `[GATED: contract, migration]`, owner authorization 2026-12-24 (build steps 10 to 17): the
  morning summary by email, built switched off. New `morning-briefing.openapi.yaml` 1.0.0-draft (the
  member's own choice), migration 0180 (two tables, RLS forced, grants in
  `docs/operations/sql/morning-briefing-domain-grants.sql`) and a worker sweep. Nothing is sent
  unless `MORNING_BRIEFING_EMAIL_ENABLED=true` and the member turned it on.
