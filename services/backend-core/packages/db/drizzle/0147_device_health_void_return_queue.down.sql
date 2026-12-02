-- 0147_device_health_void_return_queue.down.sql
--
-- Reverses 0147: drops ONLY the RT-1635 void and return queue columns and
-- their constraints from device_health. Rerunnable.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE device_health
  DROP CONSTRAINT IF EXISTS device_health_return_queue_consistent,
  DROP CONSTRAINT IF EXISTS device_health_void_queue_consistent,
  DROP CONSTRAINT IF EXISTS device_health_void_return_queue_bounds;

ALTER TABLE device_health
  DROP COLUMN IF EXISTS return_queue_held,
  DROP COLUMN IF EXISTS return_queue_pending,
  DROP COLUMN IF EXISTS void_queue_held,
  DROP COLUMN IF EXISTS void_queue_pending;

COMMIT;
