### Security
- RT-1731 (tracked as RTV-10): the tracked-selling setting
  (`GET` / `PUT /api/inventory/v1/settings/tracked-selling`) is tenant-wide, but an owner
  or tenant_admin limited to specific stores could read its preconditions and switch it on
  or off for every store. It now follows the RT-1730 count-sessions rule: such a caller reads
  the on/off value only and is refused the write with the contract's 403; a caller with no
  resolved store authority (a bearer-token context) is a 403, never tenant-wide. All-store
  owners and tenant_admins, platform admins and store_managers keep their behaviour. The
  caller and read-scope checks are now shared by both settings, with no contract change.
