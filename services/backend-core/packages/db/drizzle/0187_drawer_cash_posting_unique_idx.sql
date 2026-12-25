-- 0187_drawer_cash_posting_unique_idx — Jira RTV-111 (follows 0186): the unique key of a drawer cash work item, UNIQUE
-- (tenant, external_id) over the kind `drawer_cash`. `external_id` is the fact's provenance key
-- (`drawer_cash:movement:<movementId>` or `drawer_cash:variance:<shiftId>`, posting-feed.yaml 1.24.0-draft), so a fact's
-- posting intent can exist once. A dedicated single-statement CONCURRENTLY migration (precedents 0155, 0159), so building
-- it never blocks the posting feed's writes.
-- Deliberately NO `IF NOT EXISTS` (see 0117): an interrupted build can leave an INVALID index of this name, and a retry
-- that skipped it would be recorded as applied. With the plain form a retry fails until the operator drops it.
CREATE UNIQUE INDEX CONCURRENTLY "UQ_idx_erpnext_posting_status_drawer_cash" ON erpnext_posting_status (tenant_id, external_id) WHERE kind IN ('drawer_cash');
