### Changed
- RT-1619 `[GATED: migration]` `[GATED: contract]`, owner approval: RT-1619 comment 19264 (decisions D1 to D5 of
  RT-1618): a cashier's live admissions now end, in the same transaction as the change, when the cashier loses their
  authorization: membership revoked, role changed away from `store_staff`, store access removed (only the stores
  lost), store deleted, tenant deleted. The end reason is the new `authorization_revoked` (migration
  `0142_cashier_admissions_end_reason_authorization_revoked`, which widens one CHECK, added NOT VALID and validated in its own
  transaction; its down refuses while a row
  carries it). Admit and renew take the user and store authorization locks SHARED and the change takes them
  EXCLUSIVE, so an admit or heartbeat racing a revoke waits and is then refused, never admitted past the end. The
  `refused` 403 of `posCreateCashierAdmission` gains the optional closed-set `error.admission_ended`
  (`authorization_revoked`) for this device's own ended admission (contract `pos-cashier-admissions` 1.3.0-draft,
  additive). The operator-attribution verifier treats the boundary as exact (no 120 s tolerance on either edge),
  skips the live recheck of the predicates that caused the end while still evaluating the store, keeps a
  pre-revocation sale's attribution, and audits its late arrival; the quarantine repair refuses a claimed time past
  the boundary. User disablement has no write path in the application and is covered by the live recheck only.
  POS consumption of the signal (D5) is a later slice.
