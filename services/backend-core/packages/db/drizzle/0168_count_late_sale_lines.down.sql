-- 0168_count_late_sale_lines.down.sql
--
-- Jira RTV-43. Reverses 0168. A finding of a sale line has no effect_id, so SET NOT NULL REFUSES
-- (not_null_violation, nothing changes) while one exists: a finding is evidence and is never deleted here. FORCE RLS
-- does not hide such a row: the scan behind SET NOT NULL reads every row.

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE count_late_event_findings
  ALTER COLUMN effect_id SET NOT NULL;

ALTER TABLE count_late_event_findings
  DROP CONSTRAINT IF EXISTS count_late_findings_one_source,
  DROP CONSTRAINT IF EXISTS uq_count_late_findings_session_sale_line,
  DROP CONSTRAINT IF EXISTS fk_count_late_findings_sale_line,
  DROP COLUMN IF EXISTS sale_line_id;

COMMIT;
