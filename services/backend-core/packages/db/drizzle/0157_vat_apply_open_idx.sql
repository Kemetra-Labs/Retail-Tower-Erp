-- 0157_vat_apply_open_idx — Jira RT-1694 slice 2 (follows 0156): at most one OPEN `tenant.vat.apply` request per tenant
-- (provisioning-feed.yaml 1.3.0-draft "One open request per tenant; the latest revision wins": a new revision cancels
-- the open request and creates a new one in the same transaction). Terminal: succeeded, failed_permanent, compensated,
-- cancelled; the predicate is IMMUTABLE (no now()). A dedicated single-statement CONCURRENTLY migration (precedents
-- 0117, 0137, 0155), so building it never blocks the provisioning feed's writes.
-- Deliberately NO `IF NOT EXISTS` (see 0117): an interrupted build can leave an INVALID index of this name, and a retry
-- that skipped it would be recorded as applied while the index enforces nothing; with the plain form a retry fails
-- until the operator runs `DROP INDEX CONCURRENTLY` on it: fail closed.
CREATE UNIQUE INDEX CONCURRENTLY uq_erp_provisioning_request_open_vat_apply ON erp_provisioning_request (tenant_id) WHERE kind = 'tenant.vat.apply' AND status NOT IN ('succeeded', 'failed_permanent', 'compensated', 'cancelled');
