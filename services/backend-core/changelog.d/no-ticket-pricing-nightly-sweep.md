### Added
- RTV-19 A1b (spec 044 §5.1, MC-7 step 2; legacy RT-1485): `pricing-equivalence-sweep nightly --tenants
  <uuid,...>` sweeps each listed tenant in its own read-only transaction under its own tenant pin and
  prints one JSON line per tenant, with `shadowWindowOk` (no `unexplained` pair in either pass). One
  tenant's failure never stops the others. The nightly schedule itself is a separate, owner-approved
  deploy change.
