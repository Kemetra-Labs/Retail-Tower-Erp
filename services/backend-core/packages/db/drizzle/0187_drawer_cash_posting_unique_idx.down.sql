-- Rollback of 0187_drawer_cash_posting_unique_idx (RTV-111).
-- No guard here. If 0186 down then refuses (a shift posts its drawer cash), run `migrate up` at once: without this
-- index every new drawer cash fact fails and the till gets a 500.
DROP INDEX CONCURRENTLY IF EXISTS "UQ_idx_erpnext_posting_status_drawer_cash";
