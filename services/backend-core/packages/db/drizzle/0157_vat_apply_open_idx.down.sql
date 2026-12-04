-- Rollback of 0157_vat_apply_open_idx (RT-1694).
DROP INDEX CONCURRENTLY IF EXISTS uq_erp_provisioning_request_open_vat_apply;
