-- 0169_count_time_zones.down.sql
--
-- RTV-44 -- rollback for 0169. The site zone is telemetry that the next heartbeat reports again; when a store's zone
-- changed stays in the audit log (`store.timezone.changed`).

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE connector_health
  DROP CONSTRAINT IF EXISTS connector_health_site_timezone_stamps,
  DROP CONSTRAINT IF EXISTS connector_health_site_timezone_len,
  DROP COLUMN IF EXISTS site_timezone_since,
  DROP COLUMN IF EXISTS site_timezone_reported_at,
  DROP COLUMN IF EXISTS site_timezone;

ALTER TABLE stores
  DROP COLUMN IF EXISTS timezone_changed_at;

COMMIT;
