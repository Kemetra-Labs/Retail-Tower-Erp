-- 0198_sync_failure_alert_waiting — Jira RTV-153 (`[GATED: migration]`). The sync-failure alert (0130, 0195) also
-- covers what is waiting: a till with old unsent sales, a till that went silent, a posting ERPNext has not taken.
--
-- Changes on sync_failure_alert_windows:
--   * condition_key gains 'till_unsent_sales', 'till_silent' and 'posting_waiting';
--   * device_id: the till of a window, set for the two till conditions and only for them;
--   * the two dedup rules of 0130 take the till into the key, so each till of a store has its own window. Rows
--     without a store keep the rules of 0195.
--
-- Locking: the added column has no default and the checks are added NOT VALID, so those change metadata only; they are
-- then validated under SHARE UPDATE EXCLUSIVE. The table holds one row per alert, so the index builds are short. Every
-- existing row has no till and an old condition key, so validation always passes. No policy or grant changes on this
-- table; the alert role's new SELECT grants are in docs/operations/sql/sync-failure-alert-role.sql.
-- Rollback: 0198_sync_failure_alert_waiting.down.sql.

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE sync_failure_alert_windows
  ADD COLUMN IF NOT EXISTS device_id UUID,
  DROP CONSTRAINT IF EXISTS sync_failure_alert_windows_condition_valid,
  DROP CONSTRAINT IF EXISTS sync_failure_alert_windows_device_scope,
  DROP CONSTRAINT IF EXISTS fk_sync_failure_alert_windows_device,
  DROP CONSTRAINT IF EXISTS sync_failure_alert_windows_dedup_uk;

ALTER TABLE sync_failure_alert_windows
  ADD CONSTRAINT sync_failure_alert_windows_condition_valid
    CHECK (condition_key IN ('posting_permanently_rejected', 'sale_failed_needs_repair',
                             'opening_refused', 'opening_late',
                             'till_unsent_sales', 'till_silent', 'posting_waiting')) NOT VALID,
  ADD CONSTRAINT sync_failure_alert_windows_device_scope
    CHECK ((device_id IS NOT NULL) = (condition_key IN ('till_unsent_sales', 'till_silent'))) NOT VALID,
  ADD CONSTRAINT fk_sync_failure_alert_windows_device
    FOREIGN KEY (device_id, tenant_id, store_id) REFERENCES devices (id, tenant_id, store_id)
    ON DELETE RESTRICT NOT VALID;

DROP INDEX IF EXISTS sync_failure_alert_windows_one_open_uidx;

CREATE UNIQUE INDEX IF NOT EXISTS sync_failure_alert_windows_dedup_uidx
  ON sync_failure_alert_windows
     (tenant_id, store_id, condition_key, (COALESCE(device_id, '00000000-0000-0000-0000-000000000000'::uuid)), window_seq)
  WHERE store_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS sync_failure_alert_windows_one_open_uidx
  ON sync_failure_alert_windows
     (tenant_id, store_id, condition_key, (COALESCE(device_id, '00000000-0000-0000-0000-000000000000'::uuid)))
  WHERE cleared_at IS NULL AND store_id IS NOT NULL;

COMMIT;

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE sync_failure_alert_windows VALIDATE CONSTRAINT sync_failure_alert_windows_condition_valid;
ALTER TABLE sync_failure_alert_windows VALIDATE CONSTRAINT sync_failure_alert_windows_device_scope;
ALTER TABLE sync_failure_alert_windows VALIDATE CONSTRAINT fk_sync_failure_alert_windows_device;

COMMIT;
