### Security
- RT-1730: the Count Session switch (`GET` / `PUT
  /api/inventory/v1/settings/count-sessions`) now respects store authority. An
  `owner` or `tenant_admin` whose membership is limited to specific stores
  could read the organization-wide readiness (every store's blockers, with
  device and warehouse subjects) and switch the tenant-wide setting on or off.
  Such a caller now reads the on/off value only, the same body a
  `store_manager` gets, without the readiness being evaluated, and gets the
  documented 403 `forbidden` on `PUT` before body validation, readiness or any
  write (`CountActivationAccessGuard`, owner decision 2026-12-06 on RT-1724,
  revised D4). A caller with no resolved store authority (a `dashboard_api`
  bearer) gets 403 on both. All-store owners and tenant admins and platform
  admins keep their results and the 409s. No contract, migration or RLS change.
