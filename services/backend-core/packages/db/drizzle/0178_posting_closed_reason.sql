-- 0178_posting_closed_reason — Jira RTV-92 (RTV-31 slice 2b-2, part 1; `[GATED: migration]`). Why a posting row is closed
-- although nobody failed: it is history from before the books started, a return or void of such a sale, or a part of an
-- opening balance batch that was replaced.
--
-- The row stays `permanently_rejected`, so everything that asks "is this row finished?" stays right without a change.
-- The places that count failures leave out a row with a reason. Its own category, message and document stay.
-- A purchase row is never closed: its state feeds supplier balances, which have no meaning for a closed row.
--
-- One backfill: parts of an opening that was replaced before this migration are closed as `superseded`, as the code does
-- from now on. Nothing would close them later, so they would stay in the failure lists for good. Only the new column
-- changes. The three tables force row-level security, so the update lifts FORCE for its own transaction: the owner must
-- see every tenant. An older API that replaces an opening after this migration leaves such rows; running it again closes
-- them.
--
-- Grants and policies: none new; the grants on this table are table-wide.
-- DATA-LIFECYCLE CLASSIFICATION (SI-012 / §XIV): BUSINESS-CLASS. A closed code, no party name, no amount.
--
-- Locking: a nullable column without a default and a NOT VALID CHECK change only the catalog (ACCESS EXCLUSIVE, with
-- lock_timeout). The backfill runs under that lock, but starts from the replaced batches, of which only lab and synthetic
-- tenants have a few, and finds their rows by primary key. VALIDATE then scans under SHARE UPDATE EXCLUSIVE, which blocks neither reads nor writes.
-- Re-runnable. Rollback: 0178_posting_closed_reason.down.sql, refused while a row is closed as history.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE erpnext_posting_status
  ADD COLUMN IF NOT EXISTS closed_reason TEXT;

ALTER TABLE erpnext_posting_status
  DROP CONSTRAINT IF EXISTS erpnext_posting_status_closed_reason,
  ADD CONSTRAINT erpnext_posting_status_closed_reason CHECK (
    closed_reason IS NULL
    OR (status = 'permanently_rejected'
        AND closed_reason IN ('before_books_start', 'return_of_older_sale', 'superseded')
        AND (closed_reason = 'superseded') = (kind IN ('opening_stock', 'opening_ledger'))
        AND kind NOT IN ('purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return'))) NOT VALID;

ALTER TABLE erpnext_posting_status NO FORCE ROW LEVEL SECURITY;
ALTER TABLE books_cutover_batches NO FORCE ROW LEVEL SECURITY;
ALTER TABLE books_cutover_parts NO FORCE ROW LEVEL SECURITY;

UPDATE erpnext_posting_status s
   SET closed_reason = 'superseded'
  FROM books_cutover_parts p
  JOIN books_cutover_batches n ON n.replaces_batch_id = p.batch_id
 WHERE s.id = p.posting_status_id
   AND s.status = 'permanently_rejected'
   AND s.closed_reason IS NULL;

ALTER TABLE books_cutover_parts FORCE ROW LEVEL SECURITY;
ALTER TABLE books_cutover_batches FORCE ROW LEVEL SECURITY;
ALTER TABLE erpnext_posting_status FORCE ROW LEVEL SECURITY;

COMMIT;

ALTER TABLE erpnext_posting_status VALIDATE CONSTRAINT erpnext_posting_status_closed_reason;
