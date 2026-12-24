-- 0174_count_late_sale_lines.sql
--
-- Jira RTV-43. `[GATED: migration]`. Applying it to a lab or live database needs its own approval.
--
-- PROBLEM. A late-event finding of a Count Session names a stock movement. A late sale whose line wrote no movement
-- (sale effects off, a unit or precision that cannot be written) lowers ERPNext all the same, and nothing is recorded.
--
-- FIX, on count_late_event_findings:
--   sale_line_id UUID NULL: the sale line of such a sale; effect_id becomes nullable. A CHECK keeps exactly one of
--     the two, and UNIQUE (session_id, sale_line_id) records each line once per session.
--   uq_count_late_findings_session_effect stays: 0118's foreign key uses it.
--
-- Grants: none. The domain role already holds SELECT and INSERT on the table. RLS is unchanged.
--
-- Lock discipline: brief ACCESS EXCLUSIVE on a small table that no sale path touches, and SHARE ROW EXCLUSIVE on
-- sale_lines for the foreign key (every existing value is NULL, so sale_lines is not scanned). lock_timeout 2s.
--
-- DATA-LIFECYCLE CLASSIFICATION (§XIV): a UUID. No PII, no money.
--
-- Re-runnable. Reversal: 0174_count_late_sale_lines.down.sql REFUSES while a finding of a sale line exists.

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE count_late_event_findings
  ADD COLUMN IF NOT EXISTS sale_line_id UUID,
  ALTER COLUMN effect_id DROP NOT NULL;

ALTER TABLE count_late_event_findings
  DROP CONSTRAINT IF EXISTS count_late_findings_one_source,
  DROP CONSTRAINT IF EXISTS uq_count_late_findings_session_sale_line,
  DROP CONSTRAINT IF EXISTS fk_count_late_findings_sale_line;

ALTER TABLE count_late_event_findings
  ADD CONSTRAINT count_late_findings_one_source CHECK (num_nonnulls(effect_id, sale_line_id) = 1),
  ADD CONSTRAINT uq_count_late_findings_session_sale_line UNIQUE (session_id, sale_line_id),
  ADD CONSTRAINT fk_count_late_findings_sale_line
    FOREIGN KEY (sale_line_id) REFERENCES sale_lines (id) ON DELETE RESTRICT;

COMMENT ON COLUMN count_late_event_findings.sale_line_id IS
  'RTV-43: the line of a processed late sale that wrote no stock movement; effect_id is then NULL.';

COMMIT;
