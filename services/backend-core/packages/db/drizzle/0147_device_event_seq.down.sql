-- 0147_device_event_seq.down.sql
--
-- Reverses 0147 (RT-1636): drops `device_event_seqs` and ONLY the two
-- device_health sequence columns and their constraints. Rerunnable.
--
-- SAFETY: the Count Cut barrier fails closed without these (every device then
-- reads an unknown sequence), so the down does not refuse while rows exist.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE device_health
  DROP CONSTRAINT IF EXISTS device_health_device_seq_bounds,
  DROP CONSTRAINT IF EXISTS device_health_device_seq_consistent;

ALTER TABLE device_health
  DROP COLUMN IF EXISTS device_seq_last_issued,
  DROP COLUMN IF EXISTS device_seq_floor;

DROP TABLE IF EXISTS device_event_seqs;

COMMIT;
