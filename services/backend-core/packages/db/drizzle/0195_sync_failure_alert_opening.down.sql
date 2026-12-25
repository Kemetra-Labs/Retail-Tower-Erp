-- Rollback of 0195_sync_failure_alert_opening. The older code knows no business-wide alert, so those windows and their
-- delivery claims are removed (they are alert state only: after a new `up`, an open condition alerts once more).
-- Run as the migration owner with row security bypassed; under FORCE RLS without it nothing is deleted and
-- SET NOT NULL fails, so the rollback stops whole.
BEGIN;

SET LOCAL lock_timeout = '2s';

DELETE FROM sync_failure_alert_deliveries d
 USING sync_failure_alert_windows w
 WHERE w.tenant_id = d.tenant_id AND w.id = d.window_id AND w.store_id IS NULL;
DELETE FROM sync_failure_alert_windows WHERE store_id IS NULL;

DROP INDEX IF EXISTS sync_failure_alert_windows_business_dedup_uidx;
DROP INDEX IF EXISTS sync_failure_alert_windows_business_one_open_uidx;

ALTER TABLE sync_failure_alert_windows
  DROP CONSTRAINT IF EXISTS sync_failure_alert_windows_store_scope,
  DROP CONSTRAINT IF EXISTS sync_failure_alert_windows_condition_valid;
ALTER TABLE sync_failure_alert_windows
  ADD CONSTRAINT sync_failure_alert_windows_condition_valid
    CHECK (condition_key IN ('posting_permanently_rejected', 'sale_failed_needs_repair')),
  ALTER COLUMN store_id SET NOT NULL;

COMMIT;
