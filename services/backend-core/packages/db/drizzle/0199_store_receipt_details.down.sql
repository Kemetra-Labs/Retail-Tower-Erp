-- Rollback of 0200_store_receipt_details. Refuses while any revision exists: the history is the change record.
BEGIN;

SET LOCAL lock_timeout = '2s';

DO $$
BEGIN
  IF to_regclass('store_receipt_detail_revisions') IS NOT NULL THEN
    LOCK TABLE store_receipt_detail_revisions IN ACCESS EXCLUSIVE MODE;
    -- The table is FORCE RLS: look past it as its owner, or the check would see nothing.
    ALTER TABLE store_receipt_detail_revisions NO FORCE ROW LEVEL SECURITY;
    IF EXISTS (SELECT 1 FROM store_receipt_detail_revisions) THEN
      RAISE EXCEPTION 'cannot roll back 0200: store receipt detail revisions exist';
    END IF;
  END IF;
END $$;

DROP TABLE IF EXISTS store_receipt_detail_revisions;

COMMIT;
