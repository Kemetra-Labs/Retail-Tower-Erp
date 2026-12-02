-- 0144_catalog_change_log_writer_xid.sql
--
-- Jira RT-1625 (RT-914 Wave 2 finding c19357, CAT-A5-02 in RT-447 c11766). `[GATED: migration]`.
-- Owner authority: RT-1625 is the owner-created Implementation issue whose scope is "a commit-safe delta
-- cursor in Backend-Core (for example a visibility horizon such as `pg_snapshot_xmin`-bounded reads)", and
-- the owner authorized its PR and merge on a green `required` in the project chat on 2026-12-02. Applying it
-- to a lab or live database is NOT authorized by that approval.
--
-- PROBLEM. `catalog_change_log.sequence` (0015) is an IDENTITY, allocated when the trigger INSERTs, which is
-- BEFORE the catalog write commits. Two concurrent writers can therefore commit out of sequence order: the
-- one holding the LOWER sequence can commit LAST. The delta read advanced its cursor past the highest
-- sequence it could see, so a lower sequence that became visible later was never served.
--
-- FIX (official PostgreSQL facility, PG 13+: pg_current_xact_id(), pg_current_snapshot(), pg_snapshot_xmin(),
-- the xid8 type). Each change-log row records the top-level transaction id of the catalog write that produced
-- it. The delta read serves only rows whose writer transaction id is below the read snapshot's xmin: every
-- such transaction has finished, so no row can still appear below that horizon. The cursor becomes the
-- position (writer_xid, sequence), which is final below the horizon.
--
-- This file adds ONE column and nothing else (the access-path index is 0145, built CONCURRENTLY):
--   writer_xid xid8 NOT NULL. Existing rows get '0' through a constant default, which PostgreSQL stores in
--   the catalog without rewriting the table; every one of them was committed before this migration, so
--   ordering them before every live transaction is correct. The column default then switches to
--   pg_current_xact_id(), so the 0015 trigger INSERTs (which name no writer_xid) record the writer's own
--   transaction id. The triggers themselves are unchanged.
--
-- Lock discipline: both ALTERs need ACCESS EXCLUSIVE for a catalog-only change; lock_timeout 2s keeps a
-- queued ALTER from stalling catalog writes behind it.
--
-- DATA-LIFECYCLE CLASSIFICATION (§XIV): a transaction id per derived change-log row. No PII, no money, no
-- secret. Lives and dies with its row.
--
-- Re-runnable: ADD COLUMN IF NOT EXISTS; SET DEFAULT is idempotent.
-- Reversible via 0144_catalog_change_log_writer_xid.down.sql.

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE catalog_change_log
  ADD COLUMN IF NOT EXISTS writer_xid xid8 NOT NULL DEFAULT '0'::xid8;

ALTER TABLE catalog_change_log
  ALTER COLUMN writer_xid SET DEFAULT pg_current_xact_id();

COMMENT ON COLUMN catalog_change_log.writer_xid IS
  'RT-1625: top-level transaction id of the catalog write that produced this row (0 = written before 0144). '
  'The delta read serves a row only once writer_xid is below its snapshot xmin.';

COMMIT;
