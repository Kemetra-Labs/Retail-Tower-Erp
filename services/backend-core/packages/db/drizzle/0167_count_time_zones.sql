-- 0167_count_time_zones -- Jira RTV-44 [GATED: migration].
--
-- A stock count reaches ERPNext in the right order with the sales around it only while the store and the ERPNext site keep
-- the same local time. These columns hold what Backend-Core needs to refuse a count otherwise.
--
--   connector_health.site_timezone              the ERPNext site's zone, self-reported on the heartbeat
--   connector_health.site_timezone_reported_at  SERVER clock of the last beat that carried it: the only freshness clock.
--                                               A beat without the field keeps the three values and goes stale
--   connector_health.site_timezone_since        SERVER clock since when this value is known: the first report, or the
--                                               first report of a different value
--   stores.timezone_changed_at                  when the store's zone last changed; NULL = not since this migration
--
-- Additive and nullable: no backfill, no new table, no policy or grant change. A NULL site zone means "not reported",
-- which a count treats as not ready (fail closed).
--
-- BUSINESS-class telemetry, no PII, no secret, no money (§XIV).
--
-- Locks: ACCESS EXCLUSIVE on both tables for a catalog change only (no rewrite); lock_timeout 5s. On a timeout nothing is
-- applied.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE connector_health
  ADD COLUMN site_timezone             TEXT,
  ADD COLUMN site_timezone_reported_at TIMESTAMPTZ,
  ADD COLUMN site_timezone_since       TIMESTAMPTZ,
  ADD CONSTRAINT connector_health_site_timezone_len
    CHECK (site_timezone IS NULL OR length(site_timezone) BETWEEN 1 AND 64),
  -- The zone and its two server stamps travel together.
  ADD CONSTRAINT connector_health_site_timezone_stamps
    CHECK ((site_timezone IS NULL) = (site_timezone_reported_at IS NULL)
       AND (site_timezone IS NULL) = (site_timezone_since IS NULL));

ALTER TABLE stores
  ADD COLUMN timezone_changed_at TIMESTAMPTZ;

COMMIT;
