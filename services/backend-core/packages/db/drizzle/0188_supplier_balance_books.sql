-- 0188_supplier_balance_books — Jira RTV-87 (RTV-31 readiness report, slice 1, `[GATED: migration]`). What ERPNext says
-- about a tenant's books, kept on the supplier balance request that asked for it: whether the Company already has live
-- entries, and the fiscal years ERPNext accepts for it. Contract erpnext-connector/supplier-balance-feed.yaml
-- 1.1.0-draft. Read by the books start date conditions (0179); recording a start date stays switched off in the code.
--
-- Both columns are NULL unless a completed or failed report carried the answer; an answer is always whole.
--
-- Grants and policies: none new; the table's grants (0165) are table-wide.
-- DATA-LIFECYCLE CLASSIFICATION (SI-012 / §XIV): BUSINESS-CLASS. A yes or no and calendar dates; no personal data.
--
-- Locking: adding nullable columns without a default changes only the catalog; the CHECK scans this small table (at most
-- a week of requests per tenant) under ACCESS EXCLUSIVE, with lock_timeout.
-- Re-runnable: ADD COLUMN IF NOT EXISTS, and the CHECK is dropped IF EXISTS first.
-- Rollback: 0188_supplier_balance_books.down.sql. It never refuses: the next reading brings the answer back.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE erpnext_supplier_balance_requests
  ADD COLUMN IF NOT EXISTS books_history TEXT,
  ADD COLUMN IF NOT EXISTS books_fiscal_years JSONB;

ALTER TABLE erpnext_supplier_balance_requests
  DROP CONSTRAINT IF EXISTS erpnext_supplier_balance_requests_books,
  ADD CONSTRAINT erpnext_supplier_balance_requests_books CHECK (
    (books_history IS NULL AND books_fiscal_years IS NULL)
    OR (status IN ('completed', 'failed') AND books_history IS NOT NULL AND books_history IN ('none', 'present')
        AND books_fiscal_years IS NOT NULL AND jsonb_typeof(books_fiscal_years) = 'array'));

COMMIT;
