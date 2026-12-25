### Changed
- RTV-97 / RTV-113 `[GATED: contract]` (wording only; no schema or version change): writes to company-wide settings now
  follow the caller's store access. All-store owners and tenant_admins and platform admins keep their behaviour, and a
  store's own settings stay with the callers of that store.
