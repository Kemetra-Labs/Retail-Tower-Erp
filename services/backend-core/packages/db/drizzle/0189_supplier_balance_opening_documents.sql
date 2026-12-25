-- 0189_supplier_balance_opening_documents — Jira RTV-90 (RTV-31 slice 2b-1, `[GATED: migration]`). The opening balance
-- documents ERPNext holds for a tenant, kept on the supplier balance request that asked for them: reference, type, name
-- and state. Contract erpnext-connector/supplier-balance-feed.yaml 1.2.0-draft. A failed opening batch is replaced only
-- after a recent answer. Lab and synthetic tenants only, as every opening balance.
--
-- NULL means there is no answer; an empty list means ERPNext holds none. Only a completed or failed report carries one.
--
-- Grants and policies: none new; the table's grants (0165) are table-wide.
-- DATA-LIFECYCLE CLASSIFICATION (SI-012 / §XIV): BUSINESS-CLASS. Opaque references and ERPNext document names; no
-- party name, no amount.
--
-- Locking: adding a nullable column without a default changes only the catalog; the CHECK scans this small table (at
-- most a week of requests per tenant) under ACCESS EXCLUSIVE, with lock_timeout.
-- Re-runnable: ADD COLUMN IF NOT EXISTS, and the CHECK is dropped IF EXISTS first.
-- Rollback: 0189_supplier_balance_opening_documents.down.sql. It never refuses: the next reading brings the answer back.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE erpnext_supplier_balance_requests
  ADD COLUMN IF NOT EXISTS opening_documents JSONB;

ALTER TABLE erpnext_supplier_balance_requests
  DROP CONSTRAINT IF EXISTS erpnext_supplier_balance_requests_opening_documents,
  ADD CONSTRAINT erpnext_supplier_balance_requests_opening_documents CHECK (
    opening_documents IS NULL
    OR (status IN ('completed', 'failed') AND jsonb_typeof(opening_documents) = 'array'));

COMMIT;
