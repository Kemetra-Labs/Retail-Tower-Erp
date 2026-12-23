-- 0164_count_line_movement_unclear.sql
--
-- Jira RTV-37 (coordinator decision 2026-12-23 under the owner's delegation, recorded on RTV-37).
-- `[GATED: migration]`. Applying it to a lab or live database is NOT authorized by that approval.
--
-- PROBLEM. A Count Session cannot say that the stock of a product moved while it was being counted and that the
-- order is not certain. It writes the variance anyway, so such a sale can be written off twice.
--
-- FIX, two additive changes; the code that uses them lands separately:
--   count_session_lines.refusal_code: one more allowed value, `count_line_movement_unclear`. The CHECK is
--     replaced in this transaction by one that allows every value the old one did, so no row can violate it.
--   count_sessions.submit_snapshot pg_snapshot NULL: `pg_current_snapshot()` at submit. "Known at submit" then
--     means exactly "visible in it", the rule 0146 gave the cut. NULL while the session is not submitted, and
--     for a session submitted before this migration.
--
-- Grants: none. The domain role already holds table-level UPDATE on both tables.
--
-- Lock discipline: brief ACCESS EXCLUSIVE on two small tables that no sale path touches. The new CHECK scans
-- count_session_lines once (one row per product per count). lock_timeout 2s.
-- count_sessions comes first, the order count commands lock in, so a running command and this file cannot deadlock.
--
-- DATA-LIFECYCLE CLASSIFICATION (§XIV): an enumerated code and a transaction snapshot. No PII, no money.
--
-- Re-runnable. Reversal: 0164_count_line_movement_unclear.down.sql REFUSES while a line holds the new value.

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE count_sessions
  ADD COLUMN IF NOT EXISTS submit_snapshot pg_snapshot;

ALTER TABLE count_session_lines
  DROP CONSTRAINT IF EXISTS count_session_lines_refusal_allowed;

ALTER TABLE count_session_lines
  ADD CONSTRAINT count_session_lines_refusal_allowed
    CHECK (refusal_code IS NULL OR refusal_code IN
      ('count_up_without_valuation_history', 'count_line_unmapped', 'count_line_uom_mismatch',
       'count_line_movement_unclear'));

COMMENT ON COLUMN count_sessions.submit_snapshot IS
  'RTV-37: pg_current_snapshot() at submit. A movement visible in it was known when the counted lines were '
  'judged; one that is not arrived later. NULL = not submitted, or submitted before 0164.';

COMMIT;
