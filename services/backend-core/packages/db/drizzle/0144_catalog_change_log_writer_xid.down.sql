-- 0144_catalog_change_log_writer_xid.down.sql - reverses 0144_catalog_change_log_writer_xid.sql (RT-1625).
--
-- Drops `catalog_change_log.writer_xid` (and, with it, the 0145 index if 0145's down has not run). The
-- column is derived (a transaction id per change-log row), so no business data is lost. Roll the API back to
-- a build before RT-1625 FIRST: that build orders by `sequence` only and never reads writer_xid, and it
-- carries the late-commit skip this migration exists to fix. IF EXISTS keeps the down re-runnable.

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE catalog_change_log DROP COLUMN IF EXISTS writer_xid;

COMMIT;
