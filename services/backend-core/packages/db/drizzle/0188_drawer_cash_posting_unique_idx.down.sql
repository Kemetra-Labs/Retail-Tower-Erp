-- Rollback of 0188_drawer_cash_posting_unique_idx (RTV-111).
DROP INDEX CONCURRENTLY IF EXISTS "UQ_idx_erpnext_posting_status_drawer_cash";
