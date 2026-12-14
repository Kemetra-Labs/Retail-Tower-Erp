### Added
- RT-1485 PR-11 core (spec 044 §5.1–§5.3, PR-V1 evidence tooling): a read-only legacy-versus-Pricing equivalence
  sweep of one imported tenant and its operator CLI `pricing-equivalence-sweep`. It compares every Store (active or
  not) and the Book layer for every live product, legacy's served price against the spec 041 resolver at the head
  revision, and reports counts by §5.3 class (`import_lag` from the last import's change-log watermark,
  `blocked_exception` for §4.4 exception values, `unexplained` otherwise) with ids and statuses only. It writes,
  serves and switches nothing; the read-down shadow, the nightly job and the metric remain PR-11's runtime half.
