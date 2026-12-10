### Changed
- RT-1767: the Postgres idempotency mirror matches `store_id` with `IS NULL` or
  `= $n` (chosen by the value) instead of `IS NOT DISTINCT FROM`, so every POS
  write's idempotency probe uses the full `idempotency_keys_scope_uidx` key.
  Same semantics; no migration or contract change.
