-- Rollback of 0196_sync_failure_alert_waiting. The older code knows none of the waiting alerts, so their windows and
-- delivery claims are removed (they are alert state only: after a new `up`, an open condition alerts once more).
-- The tables force row-level security and have no DELETE policy, so this lifts FORCE for its own transaction: the
-- migration owner must see every tenant. Roll the worker back first. Re-runnable.
BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE sync_failure_alert_windows NO FORCE ROW LEVEL SECURITY;
ALTER TABLE sync_failure_alert_deliveries NO FORCE ROW LEVEL SECURITY;

DELETE FROM sync_failure_alert_deliveries d
 USING sync_failure_alert_windows w
 WHERE w.tenant_id = d.tenant_id AND w.id = d.window_id
   AND w.condition_key IN ('till_unsent_sales', 'till_silent', 'posting_waiting');
DELETE FROM sync_failure_alert_windows
 WHERE condition_key IN ('till_unsent_sales', 'till_silent', 'posting_waiting');

DROP INDEX IF EXISTS sync_failure_alert_windows_dedup_uidx;
DROP INDEX IF EXISTS sync_failure_alert_windows_one_open_uidx;

ALTER TABLE sync_failure_alert_windows
  DROP CONSTRAINT IF EXISTS fk_sync_failure_alert_windows_device,
  DROP CONSTRAINT IF EXISTS sync_failure_alert_windows_device_scope,
  DROP CONSTRAINT IF EXISTS sync_failure_alert_windows_condition_valid,
  DROP CONSTRAINT IF EXISTS sync_failure_alert_windows_dedup_uk,
  DROP COLUMN IF EXISTS device_id;
ALTER TABLE sync_failure_alert_windows
  ADD CONSTRAINT sync_failure_alert_windows_condition_valid
    CHECK (condition_key IN ('posting_permanently_rejected', 'sale_failed_needs_repair',
                             'opening_refused', 'opening_late')),
  ADD CONSTRAINT sync_failure_alert_windows_dedup_uk
    UNIQUE (tenant_id, store_id, condition_key, window_seq);

CREATE UNIQUE INDEX IF NOT EXISTS sync_failure_alert_windows_one_open_uidx
  ON sync_failure_alert_windows (tenant_id, store_id, condition_key)
  WHERE cleared_at IS NULL;

ALTER TABLE sync_failure_alert_windows FORCE ROW LEVEL SECURITY;
ALTER TABLE sync_failure_alert_deliveries FORCE ROW LEVEL SECURITY;

COMMIT;
