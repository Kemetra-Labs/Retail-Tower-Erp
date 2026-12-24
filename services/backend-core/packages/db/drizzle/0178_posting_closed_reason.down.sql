-- Rollback of 0178_posting_closed_reason (RTV-92). Refused while a row is closed as history: without the column the older
-- release shows it as a failure, and a repair would send ERPNext a document its opening balances already contain.
-- A part of a replaced opening only returns to the failure lists; the older release still refuses to offer it again.
-- The table forces row-level security, so the check lifts FORCE for its own transaction: the owner must see every tenant.
-- Roll the API and the worker back first. Re-runnable.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE erpnext_posting_status NO FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'erpnext_posting_status'
                AND column_name = 'closed_reason') THEN
    IF EXISTS (SELECT 1 FROM erpnext_posting_status WHERE closed_reason IN ('before_books_start', 'return_of_older_sale')) THEN
      RAISE EXCEPTION '0178 rollback refused: posting rows are closed as history';
    END IF;
  END IF;
END
$$;

ALTER TABLE erpnext_posting_status
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_closed_reason,
  DROP COLUMN IF EXISTS closed_reason;

ALTER TABLE erpnext_posting_status FORCE ROW LEVEL SECURITY;

COMMIT;
