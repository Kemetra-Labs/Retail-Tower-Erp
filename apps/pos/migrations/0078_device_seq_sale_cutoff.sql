-- RTV-24 — the last sale number a build before this one may have dropped.
--
-- [GATED: migration] approval: RTV-24 allows a small additive migration of the till's local database
-- when there is no safe way without one. 0078 is the next free number after 0077.
--
-- ## Why
--
-- Builds from 0074 (RT-1636) up to this one numbered every sale and recorded the number as sent
-- (`device_seq_sends`), but the sale request left it out. Two things follow:
--   • a sale such a build already sent must be retried WITHOUT its number: Backend-Core's
--     idempotency fingerprint covers the raw body, so adding it is a 409, final for the till;
--   • Backend-Core never records those numbers, so they are gaps in the heartbeat window and keep
--     the stock count cut closed.
-- Nothing stored before 0078 says which build made a decision, so the boundary is recorded here.
--
-- ## device_seq_sale_cutoff (exactly one row, `id = 1`)
--
--   last_unsent_seq  the highest number issued when this migration ran (0 on a new till). A sale
--                    numbered at or below it is always sent without its number; a sale above it can
--                    only have been sent by a build that puts the number in the request.
--
-- It is filled here, not by the main process: the migrations run once, before any worker starts,
-- and the row commits with the schema version, so no sale can be numbered or sent in between.
--
-- ## §A2 migration safety
--
--   • Additive only: one new table with its one row, and two triggers on it. No existing table,
--     row, column or trigger is changed.
--   • A build without 0078 refuses this database (`SchemaAheadError`, RT-320). That is needed here:
--     an older build would send sales above the cutoff without their numbers.
--   • The runner applies it in its per-file transaction, after the RT-320 pre-migration snapshot.
--
-- ## Rollback
--
-- Downgrades are unsupported (RT-320). By hand, on a stopped terminal with an empty sale outbox:
--   DROP TRIGGER IF EXISTS trg_device_seq_sale_cutoff_no_update;
--   DROP TRIGGER IF EXISTS trg_device_seq_sale_cutoff_no_delete;
--   DROP TABLE IF EXISTS device_seq_sale_cutoff;

CREATE TABLE IF NOT EXISTS device_seq_sale_cutoff (
  id              INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  last_unsent_seq INTEGER NOT NULL CHECK (last_unsent_seq >= 0)
);

INSERT INTO device_seq_sale_cutoff (id, last_unsent_seq)
VALUES (1, COALESCE(
  (SELECT seq FROM sqlite_sequence WHERE name = 'device_event_seqs'),
  (SELECT MAX(device_seq) FROM device_event_seqs),
  0))
ON CONFLICT (id) DO NOTHING;

CREATE TRIGGER IF NOT EXISTS trg_device_seq_sale_cutoff_no_update
BEFORE UPDATE ON device_seq_sale_cutoff
BEGIN
  SELECT RAISE(ABORT, 'device_seq_sale_cutoff is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_device_seq_sale_cutoff_no_delete
BEFORE DELETE ON device_seq_sale_cutoff
BEGIN
  SELECT RAISE(ABORT, 'device_seq_sale_cutoff is append-only');
END;
