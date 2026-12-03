-- Rollback of 0153_purchase_posting_unique_idx (RT-1691).
DROP INDEX CONCURRENTLY IF EXISTS "UQ_idx_erpnext_posting_status_purchase";
