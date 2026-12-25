-- Rollback of 0195_sync_failure_alert_opening. The older code knows no business-wide alert, so those windows and their
-- delivery claims are removed (they are alert state only: after a new `up`, an open condition alerts once more).
-- The tables force row-level security and have no DELETE policy, so this lifts FORCE for its own transaction: the
-- migration owner must see every tenant. Roll the worker back first. Re-runnable.
BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE sync_failure_alert_windows NO FORCE ROW LEVEL SECURITY;
ALTER TABLE sync_failure_alert_deliveries NO FORCE ROW LEVEL SECURITY;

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
  ALTER COLUMN store_id SET NOT NULL,
  DROP COLUMN IF EXISTS attempt;

ALTER TABLE sync_failure_alert_windows FORCE ROW LEVEL SECURITY;
ALTER TABLE sync_failure_alert_deliveries FORCE ROW LEVEL SECURITY;

COMMIT;
