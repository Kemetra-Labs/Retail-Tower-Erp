-- Rollback of 0193_erpnext_batch_reported_expiry. The older code reads the dates back from the stored reports.
BEGIN;

SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS erpnext_tracking_map_tenant_update ON erpnext_tracking_map;

ALTER TABLE erpnext_tracking_map
  DROP CONSTRAINT IF EXISTS erpnext_tracking_map_erp_expiry_shape,
  DROP COLUMN IF EXISTS erp_expiry_date,
  DROP COLUMN IF EXISTS erp_expiry_read_at,
  DROP COLUMN IF EXISTS erp_expiry_store_id;

COMMIT;
