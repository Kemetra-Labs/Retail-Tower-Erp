### Fixed
- RT-1634 `[GATED: migration]` (RT-1491 slice A, owner-approved 2026-12-02): a stock movement whose writer
  transaction started before a Count Cut and committed after it was neither in the expected-at-cut quantity
  nor found as a late event, because `received_at` is the writer's transaction start. Migration 0146 adds
  `stock_movements.writer_xid` (the RT-1625 pattern) and `count_sessions.cut_snapshot`; the cut now counts
  exactly the movements visible in its snapshot, and the late-event scan and the RT-1424 compensation link
  judge "learned after the cut" by that snapshot. Sessions cut before 0146 keep the `received_at` rule.
