### Security
- RTV-34: the store-scoped inventory routes apply one store access check to every kind of caller,
  and a caller whose store access is not resolved gets the existing non-disclosing 404. Console
  sessions behave as before. No contract change and no migration.
