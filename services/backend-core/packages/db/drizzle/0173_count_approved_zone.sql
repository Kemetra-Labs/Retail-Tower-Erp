-- 0173_count_approved_zone -- Jira RTV-70 [GATED: migration].
--
-- The ERPNext site's time zone that a count's approval was checked against. The Connector stamps the count's document in
-- this zone and posts nothing once the site uses another one: its day and hour would move against the sales around it.
--
-- Additive and nullable: no backfill, no policy or grant change. NULL = not approved, or approved before this migration;
-- such a count is sent without the zone, as before.
--
-- BUSINESS-class configuration, no PII, no secret, no money (§XIV).
--
-- Locks: ACCESS EXCLUSIVE on count_sessions for a catalog change only (no rewrite; the CHECK scans a small table);
-- lock_timeout 5s. On a timeout nothing is applied.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE count_sessions
  ADD COLUMN approved_site_timezone TEXT,
  ADD CONSTRAINT count_sessions_approved_site_timezone_len
    CHECK (approved_site_timezone IS NULL OR length(approved_site_timezone) BETWEEN 1 AND 64);

COMMIT;
