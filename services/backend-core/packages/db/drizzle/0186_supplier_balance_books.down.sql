-- Rollback of 0186_supplier_balance_books (RTV-87). Drops the two columns and, with them, their CHECK. Nothing is
-- refused: the answer is a copy of what ERPNext says, and the next supplier balance reading brings it back.
-- Roll the API back first; the release that writes these columns fails without them.
-- Re-runnable.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE IF EXISTS erpnext_supplier_balance_requests
  DROP CONSTRAINT IF EXISTS erpnext_supplier_balance_requests_books,
  DROP COLUMN IF EXISTS books_history,
  DROP COLUMN IF EXISTS books_fiscal_years;

COMMIT;
