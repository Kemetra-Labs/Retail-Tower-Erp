### Security
- RTV-52: the routes of a single store and the destination store of a transfer apply their store
  access check to every kind of caller, and a caller whose store access is not resolved gets the
  existing non-disclosing 404. Console sessions behave as before. No contract change and no migration.
