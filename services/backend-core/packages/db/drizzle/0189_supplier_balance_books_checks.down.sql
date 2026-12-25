-- Rollback of 0189_supplier_balance_books_checks (RTV-92). Drops the two columns and their CHECK. Nothing is refused: the
-- answer is a copy of what the Connector says, and the next supplier balance reading brings it back.
-- Roll the API back first; the release that writes these columns fails without them.
-- Re-runnable.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE IF EXISTS erpnext_supplier_balance_requests
  DROP CONSTRAINT IF EXISTS erpnext_supplier_balance_requests_books_checks,
  DROP COLUMN IF EXISTS books_immutable_ledger,
  DROP COLUMN IF EXISTS books_empty_check;

COMMIT;
