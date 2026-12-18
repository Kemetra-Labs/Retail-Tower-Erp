### Changed
- RT-1485 (pricing bundle B): the Price Change Set authoring gate is now the tenant's
  `tenant_pricing_authority` row (spec 044 §6.1) instead of the
  `PRICING_AUTHORING_TENANT_ALLOWLIST` environment allowlist, which is removed. A write is
  admitted only when `authority = 'pricing'`; `legacy`, `cutover_in_progress` and a missing row
  are the same `409 pricing_authority_legacy`, reads stay open, and a failed authority read fails
  closed as 503.
