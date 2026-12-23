-- 0164_count_line_movement_unclear.down.sql
--
-- Jira RTV-37. Reverses 0164. The old CHECK does not allow `count_line_movement_unclear`, so re-adding it
-- REFUSES (check_violation, nothing changes) while a line holds that value: a skipped line is evidence and is
-- never rewritten here. FORCE RLS does not hide such a row: constraint validation reads every row.

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE count_session_lines
  DROP CONSTRAINT IF EXISTS count_session_lines_refusal_allowed;

ALTER TABLE count_session_lines
  ADD CONSTRAINT count_session_lines_refusal_allowed
    CHECK (refusal_code IS NULL OR refusal_code IN
      ('count_up_without_valuation_history', 'count_line_unmapped', 'count_line_uom_mismatch'));

ALTER TABLE count_sessions DROP COLUMN IF EXISTS submit_snapshot;

COMMIT;
