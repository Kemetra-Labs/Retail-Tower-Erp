-- 0146_stock_movements_writer_xid_count_cut_snapshot.down.sql
--
-- Jira RT-1634. Reverses 0146: drops the two columns only. A session cut while 0146 was applied keeps its
-- cut_at and watermark; after the down its late-event scan falls back to the received_at rule.

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE count_sessions DROP COLUMN IF EXISTS cut_snapshot;

ALTER TABLE stock_movements DROP COLUMN IF EXISTS writer_xid;

COMMIT;
