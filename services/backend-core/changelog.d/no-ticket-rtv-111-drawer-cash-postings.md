### Added
- RTV-111 (slice A4) `[GATED: migration]`: Backend-Core can record a shift's drawer cash facts for ERPNext and offer
  them on the posting feed as `drawer_cash`: each cash movement, and the difference found when the drawer is counted.
  Switched off in the code everywhere, so no shift posts and no tenant's behaviour changes. Migrations 0186 and 0187 add
  the switch table `tenant_drawer_cash_settings`, the answer stored once on each shift, the posting day of each fact and
  the posting kind. Run `docs/operations/sql/drawer-cash-domain-grants.sql` before the new API boots.
- RTV-111 (slice A5): a refused drawer cash fact can be sent again through `repairPosting`, with the same key and body
  and the next resolution version, unless its ERPNext entry has to be looked at first. A fact whose date was moved
  because of a wrong till clock says so (`dateCorrected`) and keeps the till's time.
