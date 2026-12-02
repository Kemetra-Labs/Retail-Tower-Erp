### Fixed
- RT-1625 `[GATED: migration]`, owner authorization 2026-12-02 (RT-914 finding c19357,
  CAT-A5-02): the POS catalog delta cursor could skip a change whose change-log sequence
  committed after a higher one, because the sequence is allocated before commit. Each
  change-log row now records its writer transaction id (`0144`, `writer_xid xid8`
  defaulting to `pg_current_xact_id()`; index `0145`, built CONCURRENTLY), and the delta
  read serves only rows whose writer finished before its snapshot
  (`writer_xid < pg_snapshot_xmin(pg_current_snapshot())`). The opaque cursor is now the
  position `(writer_xid, sequence)`; a snapshot cursor is the horizon at the snapshot. A
  cursor issued before this change, or one ahead of the current horizon, answers
  `snapshot_required` (409) so the till re-baselines. Trade-off: a change is served once
  every older writing transaction on the database server has finished, so a long open
  write transaction delays (never drops) catalog deltas. POS deltas stay off (RT-1487).
