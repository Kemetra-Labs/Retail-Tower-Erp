-- 0145_catalog_change_log_writer_xid_idx.down.sql - reverses 0145_catalog_change_log_writer_xid_idx.sql (RT-1625).
--
-- One statement, for the same reason as the up file: DROP INDEX CONCURRENTLY cannot run inside a transaction
-- block. It blocks no catalog read or write. IF EXISTS so a rollback after a failed (invalid, then manually
-- dropped) build, or after 0144's down dropped the column with it, still completes.

DROP INDEX CONCURRENTLY IF EXISTS idx_catalog_change_log_tenant_writer_xid;
