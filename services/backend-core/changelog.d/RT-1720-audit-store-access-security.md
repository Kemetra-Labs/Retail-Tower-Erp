### Security
- RT-1720: `GET /api/v1/audit/events` now also needs all-store authority. A
  `tenant_admin` whose membership is limited to specific stores could list
  other stores' audit events (the list narrows by tenant only); such a caller,
  and a caller with no resolved store authority (a `dashboard_api` bearer), now
  gets the documented 403 `forbidden`, before query validation and before any
  read, so no filter or cursor widens it (`AuditStoreAccessGuard`, owner
  decision 2026-12-06, option a). Owners, all-store tenant admins and platform
  admins keep their results. No contract, migration or RLS change.
