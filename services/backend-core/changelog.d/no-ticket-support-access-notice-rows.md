### Added

- RTV-58: while `SUPPORT_NOTICES_ENABLED=true` (off by default, now read by the API too), a support access request
  is recorded for the shop's owners and a tenant's suspension for its owners and tenant admins, for the worker to
  email. Best effort: neither is refused because of it, and a blocked write is given up after about 2 seconds. A suspension also ends an emergency entry.
