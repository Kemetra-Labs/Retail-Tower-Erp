-- RT-1636 (RT-1491 slice C, Gaps 1 and 3) — the till's per-device event sequence.
--
-- [GATED] approval: RT-1636's scope (owner-approved plan, RT-1491 comment 19461, approval c19465)
-- names "a durable local counter (local DB migration)" for this POS part.
--
-- Numbering: 0073 is `0073_return_journal_origin` (RT-1498); this file is 0074, the next free
-- number. The runner applies pending files by NAME. No earlier file is altered.
--
-- ## Why
--
-- Backend-Core's Count Cut barrier (RT-1636, Backend-Core migration 0148) requires every
-- stock-affecting event the till issued in the reported window (`pairing_floor`, `last_issued`] to
-- have been settled by the server. The till therefore numbers each sale, void and return with a
-- strictly increasing `device_seq`, sends it as `deviceSeq`, and reports the window in the heartbeat.
--
-- ## device_event_seqs (one immutable row per stock-affecting event)
--
--   device_seq   INTEGER PRIMARY KEY AUTOINCREMENT: strictly increasing and NEVER reused, even
--                across re-pairing (AUTOINCREMENT keeps the high-water mark in sqlite_sequence).
--   event_kind   'sale' | 'void' | 'return'
--   event_id     sale_id (sale_sync_outbox), void_id (sale_void_journal) or return_id (return_journal)
--   terminal_id  the pairing the event was enqueued under
--   issued_at    the enqueue instant
--
-- The rows are written by AFTER INSERT triggers on the three enqueue tables, so a seq is issued in
-- the SAME statement (hence the same transaction) as the enqueue: a crash or rollback before the
-- commit leaves neither the event nor its seq, and no seq is ever issued without its event.
--
-- ## device_seq_gates (one row per pairing whose server accepts the sequence)
--
--   terminal_id    the pairing; PRIMARY KEY
--   pairing_floor  the high-water mark when the gate opened for this pairing (the later of
--                  pairing and the first heartbeat reply with pos_contract_revision >= 5)
--   opened_at      when the gate opened
--   confirmed_boot the app run whose heartbeat last confirmed revision >= 5 (NULL until then). A
--                  restarted till holds an undecided send until this run's first reply confirms
--                  the revision, so a restart against an older Backend-Core never sends `deviceSeq`.
--
-- While a row exists for the current pairing the till sends `deviceSeq` and the heartbeat
-- `device_seq` window. The row is removed when Backend-Core stops accepting the revision (a
-- heartbeat 400), and a later re-open starts a new floor, so no event sent without its seq can
-- fall inside a reported window.
--
-- ## device_seq_sends (one immutable decision per event, made on its first send)
--
--   event_kind, event_id   the event (PRIMARY KEY)
--   device_seq             the seq sent with it, or NULL when it is sent without one
--   decided_at             when the first send decided it
--
-- Backend-Core's idempotency fingerprint covers the raw body, so every retry of an event must carry
-- the same bytes. The decision is recorded once, before the first send, and every retry reuses it,
-- whatever happens to the gate later.
--
-- ## §A2 migration safety
--
--   • Additive only: three new tables, four immutability triggers and three AFTER INSERT triggers.
--   • Ships empty; no backfill. Events enqueued before 0074 have no seq and are below every floor.
--   • Code before 0074 never names these tables. A build without 0074 refuses this database
--     (`SchemaAheadError`, RT-320), so the only way back is forward.
--   • The runner applies it in its per-file transaction, after the RT-320 pre-migration snapshot.
--
-- ## Rollback
--
-- Downgrades are unsupported (RT-320). By hand, on a stopped terminal:
--   DROP TRIGGER IF EXISTS trg_sale_sync_outbox_device_seq;
--   DROP TRIGGER IF EXISTS trg_sale_void_journal_device_seq;
--   DROP TRIGGER IF EXISTS trg_return_journal_device_seq;
--   DROP TRIGGER IF EXISTS trg_device_event_seqs_no_update;
--   DROP TRIGGER IF EXISTS trg_device_event_seqs_no_delete;
--   DROP TRIGGER IF EXISTS trg_device_seq_sends_no_update;
--   DROP TRIGGER IF EXISTS trg_device_seq_sends_no_delete;
--   DROP TABLE IF EXISTS device_seq_sends;
--   DROP TABLE IF EXISTS device_seq_gates;
--   DROP TABLE IF EXISTS device_event_seqs;

CREATE TABLE IF NOT EXISTS device_event_seqs (
  device_seq   INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  event_kind   TEXT    NOT NULL CHECK (event_kind IN ('sale', 'void', 'return')),
  event_id     TEXT    NOT NULL CHECK (length(event_id) > 0),
  terminal_id  TEXT    NOT NULL CHECK (length(terminal_id) > 0),
  issued_at    TEXT    NOT NULL CHECK (length(issued_at) > 0),
  UNIQUE (event_kind, event_id)
);

CREATE TRIGGER IF NOT EXISTS trg_device_event_seqs_no_update
BEFORE UPDATE ON device_event_seqs
BEGIN
  SELECT RAISE(ABORT, 'device_event_seqs: a seq is immutable (RT-1636)');
END;

CREATE TRIGGER IF NOT EXISTS trg_device_event_seqs_no_delete
BEFORE DELETE ON device_event_seqs
BEGIN
  SELECT RAISE(ABORT, 'device_event_seqs is append-only: DELETE is denied (RT-1636)');
END;

CREATE TABLE IF NOT EXISTS device_seq_gates (
  terminal_id    TEXT    NOT NULL PRIMARY KEY CHECK (length(terminal_id) > 0),
  pairing_floor  INTEGER NOT NULL CHECK (pairing_floor >= 0),
  opened_at      TEXT    NOT NULL CHECK (length(opened_at) > 0),
  confirmed_boot TEXT    CHECK (confirmed_boot IS NULL OR length(confirmed_boot) > 0)
);

CREATE TABLE IF NOT EXISTS device_seq_sends (
  event_kind   TEXT    NOT NULL CHECK (event_kind IN ('sale', 'void', 'return')),
  event_id     TEXT    NOT NULL CHECK (length(event_id) > 0),
  device_seq   INTEGER CHECK (device_seq IS NULL OR device_seq >= 1),
  decided_at   TEXT    NOT NULL CHECK (length(decided_at) > 0),
  PRIMARY KEY (event_kind, event_id)
);

CREATE TRIGGER IF NOT EXISTS trg_device_seq_sends_no_update
BEFORE UPDATE ON device_seq_sends
BEGIN
  SELECT RAISE(ABORT, 'device_seq_sends: a send decision is immutable (RT-1636)');
END;

CREATE TRIGGER IF NOT EXISTS trg_device_seq_sends_no_delete
BEFORE DELETE ON device_seq_sends
BEGIN
  SELECT RAISE(ABORT, 'device_seq_sends is append-only: DELETE is denied (RT-1636)');
END;

CREATE TRIGGER IF NOT EXISTS trg_sale_sync_outbox_device_seq
AFTER INSERT ON sale_sync_outbox
BEGIN
  INSERT INTO device_event_seqs (event_kind, event_id, terminal_id, issued_at)
  VALUES ('sale', NEW.sale_id, NEW.terminal_id, NEW.enqueued_at);
END;

CREATE TRIGGER IF NOT EXISTS trg_sale_void_journal_device_seq
AFTER INSERT ON sale_void_journal
BEGIN
  INSERT INTO device_event_seqs (event_kind, event_id, terminal_id, issued_at)
  VALUES ('void', NEW.void_id, NEW.terminal_id, NEW.requested_at);
END;

CREATE TRIGGER IF NOT EXISTS trg_return_journal_device_seq
AFTER INSERT ON return_journal
BEGIN
  INSERT INTO device_event_seqs (event_kind, event_id, terminal_id, issued_at)
  VALUES ('return', NEW.return_id, NEW.terminal_id, NEW.created_at);
END;
