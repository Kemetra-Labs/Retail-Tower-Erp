### Added
- RT-1485 PR-16a-2b `[GATED: migration]`, owner decision 2026-11-23 ("A: amend 0123", RT-1485 comment 18554):
  the legacy price import is repeatable (spec 044 §4.3). Each run that changes something publishes its own
  `legacy_import` set and revision: a changed or currency-changed legacy price supersedes the active row with a
  carried-forward head and a new open event from the import instant; a removed price (override retired, product
  retired, price cleared) ends the row at that instant; Zone rows and future-dated rows, which legacy cannot express,
  are ended or cancelled; an absolute key keeps its basis and a key with mixed bases is reset in the MC-1 basis. An
  unchanged run writes no revision. Fully ended import sets become `superseded`. Migration
  `0162_pricing_legacy_import_delta` amends 0123: one unpublished `legacy_import` set per tenant (was one live set),
  and a legacy import may be any revision (was revision 1). Its down refuses once a delta import is published. A
  tenant with any revision that is not a legacy import is still refused (the R1 case arrives with PR-16b). No
  scheduled run yet and no run on a real tenant before the PR-03E census.
