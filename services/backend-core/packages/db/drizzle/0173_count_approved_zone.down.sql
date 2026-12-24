-- 0173_count_approved_zone.down.sql
--
-- RTV-70 -- rollback for 0173. A count approved but not yet posted loses its zone and is sent as before it.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE count_sessions
  DROP CONSTRAINT IF EXISTS count_sessions_approved_site_timezone_len,
  DROP COLUMN IF EXISTS approved_site_timezone;

COMMIT;
