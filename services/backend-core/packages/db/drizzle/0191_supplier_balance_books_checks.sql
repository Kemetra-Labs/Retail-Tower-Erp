-- 0191_supplier_balance_books_checks — Jira RTV-92 (RTV-31 slice 2b-2, part 2; `[GATED: migration]`). Two more facts of
-- the books answer (0188) on the supplier balance request: whether ERPNext uses its immutable ledger, and whether the
-- Connector can check that the books are empty just before it posts an opening part. Contract
-- erpnext-connector/supplier-balance-feed.yaml 1.3.0-draft. Read by the conditions of the books start date and of the
-- opening submit; recording a start date stays switched off in the code.
--
-- NULL means the Connector did not say, which an older one never does. Only an answer about the books carries them.
--
-- Grants and policies: none new; the table's grants (0165) are table-wide.
-- DATA-LIFECYCLE CLASSIFICATION (SI-012 / §XIV): BUSINESS-CLASS. Two yes or no facts; no personal data.
--
-- Locking: adding nullable columns without a default changes only the catalog; the CHECK scans this small table (at most
-- a week of requests per tenant) under ACCESS EXCLUSIVE, with lock_timeout.
-- Re-runnable: ADD COLUMN IF NOT EXISTS, and the CHECK is dropped IF EXISTS first.
-- Rollback: 0191_supplier_balance_books_checks.down.sql. It never refuses: the next reading brings the answer back.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE erpnext_supplier_balance_requests
  ADD COLUMN IF NOT EXISTS books_immutable_ledger BOOLEAN,
  ADD COLUMN IF NOT EXISTS books_empty_check BOOLEAN;

ALTER TABLE erpnext_supplier_balance_requests
  DROP CONSTRAINT IF EXISTS erpnext_supplier_balance_requests_books_checks,
  ADD CONSTRAINT erpnext_supplier_balance_requests_books_checks CHECK (
    books_history IS NOT NULL OR (books_immutable_ledger IS NULL AND books_empty_check IS NULL));

COMMIT;
