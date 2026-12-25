-- 0195_sync_failure_alert_opening — Jira RTV-93 (`[GATED: migration]`). The sync-failure alert (0130) also covers the
-- opening balances, which belong to the whole business and not to one store: the opening was refused, or it is late.
--
-- Changes on sync_failure_alert_windows:
--   * store_id becomes optional: NULL for the two business-wide conditions, and only for them;
--   * condition_key gains 'opening_refused' and 'opening_late';
--   * the two dedup rules of 0130 get a twin for rows without a store (NULLs are distinct in a unique key).
--
-- Locking: DROP NOT NULL and NOT VALID checks change metadata only; the checks are then validated under SHARE UPDATE
-- EXCLUSIVE. The table holds one row per alert, so the two index builds are short. Every existing row has a store and
-- an old condition key, so validation always passes. No policy or grant changes on this table; the alert role's new
-- SELECT grants are in docs/operations/sql/sync-failure-alert-role.sql.
-- Rollback: 0195_sync_failure_alert_opening.down.sql.

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE sync_failure_alert_windows
  ALTER COLUMN store_id DROP NOT NULL,
  DROP CONSTRAINT IF EXISTS sync_failure_alert_windows_condition_valid,
  DROP CONSTRAINT IF EXISTS sync_failure_alert_windows_store_scope;

ALTER TABLE sync_failure_alert_windows
  ADD CONSTRAINT sync_failure_alert_windows_condition_valid
    CHECK (condition_key IN ('posting_permanently_rejected', 'sale_failed_needs_repair',
                             'opening_refused', 'opening_late')) NOT VALID,
  ADD CONSTRAINT sync_failure_alert_windows_store_scope
    CHECK ((store_id IS NULL) = (condition_key IN ('opening_refused', 'opening_late'))) NOT VALID;

CREATE UNIQUE INDEX IF NOT EXISTS sync_failure_alert_windows_business_dedup_uidx
  ON sync_failure_alert_windows (tenant_id, condition_key, window_seq)
  WHERE store_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS sync_failure_alert_windows_business_one_open_uidx
  ON sync_failure_alert_windows (tenant_id, condition_key)
  WHERE cleared_at IS NULL AND store_id IS NULL;

COMMIT;

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE sync_failure_alert_windows VALIDATE CONSTRAINT sync_failure_alert_windows_condition_valid;
ALTER TABLE sync_failure_alert_windows VALIDATE CONSTRAINT sync_failure_alert_windows_store_scope;

COMMIT;
