### Fixed
- **RTV-45: the pilot store setup script no longer creates a store without a time zone.**
  `packages/db/src/cli/bootstrap-pilot.ts` set none, so the store started on the column
  default `UTC` and a Cairo business day began at 02:00 or 03:00. `PILOT_STORE_TIMEZONE`
  is now required: a name the stores API accepts and PostgreSQL knows. A missing or
  unknown zone exits 4 and writes nothing. A re-run never changes the zone of a store
  that exists; it prints the store's own zone and warns when it is not the one given.
  No OpenAPI, migration or dependency change.
