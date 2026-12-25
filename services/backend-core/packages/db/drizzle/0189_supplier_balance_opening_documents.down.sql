-- Rollback of 0189_supplier_balance_opening_documents (RTV-90). Drops the column and, with it, its CHECK. Nothing is
-- refused: the answer is a copy of what ERPNext holds, and the next supplier balance reading brings it back.
-- Roll the API back first; the release that writes this column fails without it.
-- Re-runnable.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE IF EXISTS erpnext_supplier_balance_requests
  DROP CONSTRAINT IF EXISTS erpnext_supplier_balance_requests_opening_documents,
  DROP COLUMN IF EXISTS opening_documents;

COMMIT;
