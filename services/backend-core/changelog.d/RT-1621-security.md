### Security
- RT-1621 `[GATED: migration]`, owner approval: RT-1621 comment 19305 (design: RT-1620 option 4, comment 19304): a
  cashier who loses their role or store access while holding no live admission at a store they worked before now
  leaves a recorded boundary, a row in the new `cashier_authorization_losses` table (migration
  `0143_cashier_authorization_losses`, FORCE RLS, SELECT and INSERT only). The quarantine repair reads it like an
  admission ended `authorization_revoked`, so a sale claimed inside that gap is no longer attributed after the role or
  access is restored. A later admission still lifts the boundary. Deploy: run
  `docs/operations/sql/cashier-authorization-losses-domain-grants.sql` in step 2 (the API refuses to boot without it).
  Losses before 0143 are unknowable and stay covered only while they last (owner decision: fail-open).
