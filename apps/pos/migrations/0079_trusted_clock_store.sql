-- RTV-20 B4 — what the till's trusted clock keeps across a restart (spec 043 §4.1, §4.2, §10.4).
--
-- [GATED: migration] approval: RTV-20 (spec 044 §14.5 B4, "gated local migration"). 0079 is the next
-- free number after 0078.
--
-- ## trusted_clock_marks (at most one row, `id = 1`)
--
--   sealed_body  Electron safeStorage (DPAPI on Windows) over JSON: the highest trusted (server-anchored)
--                time, the highest wall-clock reading, the last untrusted-episode number and the open
--                episode. There is deliberately no plain column with a mark in it: it could be edited, and
--                code could come to trust it (the 0041 rule).
--   sealed_at    when the body was last sealed, by the till's own time. Diagnostic only; nothing reads it.
--
-- `cashier_offline_clock_hwm` (0041) stays as it is: it is a WALL-clock mark for offline sign-in, while
-- these marks separate trusted time from wall time.
--
-- ## clock_incident_queue
--
-- Evidence of a wrong wall clock, waiting for `POST /api/pos/v1/pricing/clock-incidents`. Written in the
-- same transaction as the marks, because the saved marks no longer hold the episode it came from.
--
--   tenant_id, branch_id, terminal_id, paired_at
--                the pairing at the time of the write (`terminal_assignment`); only the current pairing's
--                rows may be sent. An episode that spans a re-pair is reported under the new pairing.
--   *_ms         whole milliseconds since the Unix epoch. Integers, not dates: `from_wall_ms` is the till's
--                own time and may be forged to a year no date format holds.
--   UNIQUE       the server's idempotency key (device, kind, episode)
--
-- No secrets, no PII, no money.
--
-- ## §A2 migration safety
--
--   • Additive only: two new tables, IF NOT EXISTS, shipped empty. Nothing existing is touched.
--   • The runner applies it in its per-file transaction, after the RT-320 pre-migration snapshot.
--
-- ## Rollback
--
-- Downgrades are unsupported (RT-320). By hand, on a stopped terminal:
--   DROP TABLE IF EXISTS clock_incident_queue;
--   DROP TABLE IF EXISTS trusted_clock_marks;

CREATE TABLE IF NOT EXISTS trusted_clock_marks (
  id           INTEGER  NOT NULL PRIMARY KEY CHECK (id = 1),
  sealed_body  BLOB     NOT NULL
               CHECK (typeof(sealed_body) = 'blob' AND length(sealed_body) > 0),
  sealed_at    TEXT     NOT NULL CHECK (length(sealed_at) > 0)
);

CREATE TABLE IF NOT EXISTS clock_incident_queue (
  id                INTEGER  NOT NULL PRIMARY KEY AUTOINCREMENT,
  tenant_id         TEXT     NOT NULL,
  branch_id         TEXT     NOT NULL,
  terminal_id       TEXT     NOT NULL,
  paired_at         INTEGER  NOT NULL,
  kind              TEXT     NOT NULL CHECK (kind IN ('ran_ahead', 'rolled_back')),
  untrusted_episode INTEGER  NOT NULL CHECK (untrusted_episode >= 1),
  by_ms             INTEGER  NOT NULL CHECK (by_ms >= 0),
  trusted_floor_ms  INTEGER  NOT NULL,
  from_wall_ms      INTEGER  NOT NULL,
  anchored_at_ms    INTEGER  NOT NULL,
  UNIQUE (tenant_id, branch_id, terminal_id, paired_at, kind, untrusted_episode)
);
