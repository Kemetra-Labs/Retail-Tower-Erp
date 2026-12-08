-- Rollback of 0159_opening_posting_unique_idx (RT-1702).
DROP INDEX CONCURRENTLY IF EXISTS "UQ_idx_erpnext_posting_status_opening";
