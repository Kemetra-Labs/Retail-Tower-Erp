### Fixed

- **RTV-121: a stock run no longer extends a batch expiry that a person shortened.**
  ERPNext's date was applied whenever it was read after the person's correction, even when
  ERPNext itself had changed nothing, so a till could sell the batch again after its corrected
  date. An ERPNext date later than the newest date a person set, or missing, is now not applied.
  An earlier ERPNext date still applies. No migration.
