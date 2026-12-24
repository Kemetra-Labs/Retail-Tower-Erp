### Changed
- RTV-98, RTV-99, RTV-104, RTV-105 `[GATED: contract]` (wording only; no schema or version change): store access is
  checked consistently on owner and tenant_admin routes (RT-131: a role never widens a membership). Editing a store
  and previewing its time zone change follow the same check as reading it. The shipment-transfers, return-landing and
  safety-ttl settings, creating a store and renaming the company need access to every store. A caller limited to
  specific stores manages only members of those stores. All-store owners and tenant_admins, and platform admins, keep
  their behaviour in the Console. The three settings take the session cookie only, as their contract says; a bearer
  token is a 403.
