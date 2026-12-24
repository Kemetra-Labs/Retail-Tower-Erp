### Added
- RTV-58: `SUPPORT_ACCESS_MODE`, `off` by default. `report` counts platform staff requests in a
  tenant by class and route (`support_access_request_total`). Neither mode refuses a request. Any
  other value is `off`. No contract change and no migration.
