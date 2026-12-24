-- 0170_support_access_grants.down.sql
--
-- Rollback for 0170_support_access_grants.sql (RTV-58). Drops the table (its
-- triggers, policies and indexes go with it), then its guard function. Nothing
-- older was altered.
--
-- DATA LOSS: every support access request and decision is LOST. Their
-- audit_events rows are kept. Roll back any runtime that reads the table first.
--
-- Lock impact: DROP TABLE takes ACCESS EXCLUSIVE on the dropped table and on the
-- tables its foreign keys reference (users, tenants). The locks are taken first;
-- lock_timeout bounds each wait at 2s. On a timeout nothing changes; retry.

BEGIN;

SET LOCAL lock_timeout = '2s';

LOCK TABLE users, tenants IN ACCESS EXCLUSIVE MODE;

DROP TABLE IF EXISTS support_access_grants;
DROP FUNCTION IF EXISTS support_access_grants_guard();

COMMIT;
