-- 0159_opening_posting_unique_idx — Jira RT-1702 (follows 0158): the unique key of an opening work item,
-- UNIQUE (tenant, external_id) over the two opening kinds. `external_id` is the provenance key
-- (`opening_stock:<partRef>` or `opening_ledger:<batchRef>`, posting-feed.yaml 1.21.0-draft), so this is the database
-- backstop of replay-safe emission: a part's or a batch ledger's posting intent can exist once. Partial: every other
-- kind stays out of it. A single-statement CONCURRENTLY migration (precedents 0036, 0048, 0117, 0155), so building it
-- never blocks the posting feed's writes.
-- Deliberately NO `IF NOT EXISTS` (see 0117): an interrupted build can leave an INVALID index of this name, and a retry
-- that skipped it would be recorded as applied while `ON CONFLICT` cannot use an invalid index. Fail closed.
CREATE UNIQUE INDEX CONCURRENTLY "UQ_idx_erpnext_posting_status_opening" ON erpnext_posting_status (tenant_id, external_id) WHERE kind IN ('opening_stock', 'opening_ledger');
