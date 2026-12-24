### Added
- RTV-144 `[GATED: contract]`: new read `consoleGetCashDifferences` (`GET /api/v1/cash-differences`,
  `console-cash-differences.openapi.yaml` 1.0.0-draft). Per store in scope: short and over (never netted)
  per currency, a repeated-shortage flag over the last 7 days, shifts closed without a count, shifts still
  open and tills that may hold unsent closes. No person is named. Read only. No migration.
