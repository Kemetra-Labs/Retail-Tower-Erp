-- 0147_device_health_void_return_queue.sql
--
-- RT-1635 (RT-1491 slice B, Gap 2): the till's unresolved void and return
-- counts on its stored heartbeat, so the Count Cut barrier can wait for them.
-- [GATED] migration, owner-authorized 2026-12-02 (RT-1491 decision record
-- c19461, approval c19465): additive nullable columns, no backfill.
--
-- Source-of-truth artifacts:
--   - packages/contracts/openapi/pos-device-health.openapi.yaml
--       (`void_queue` and `return_queue` on the heartbeat, 1.2.0-draft)
--   - packages/db/__tests__/migration/0147-device-health-void-return-queue.spec.ts
--
-- `device_health` (0068, 0090) gains, as the last stored beat reported them:
--   void_queue_pending      voids journaled on this pairing and not yet
--                           settled by Backend-Core (pending or unknown)
--   void_queue_held         the same, from an earlier pairing of the till
--   return_queue_pending    returns journaled on this pairing and not yet
--                           settled by Backend-Core (pending or unknown)
--   return_queue_held       the same, from an earlier pairing of the till
-- A pair both NULL means unknown (a beat that carried no such queue, or a
-- till older than the field): never 0. Counts only: no void, return or sale
-- id, number or amount. A refused void or return is final and moves neither
-- stock nor cash, so it is not counted (no dead-letter column).
--
-- Nullable columns with no default are a catalog-only change: no rewrite and
-- no backfill. The lock wait is bounded so a busy heartbeat path cannot hold
-- the migration (or be held by it) for long.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE device_health
  ADD COLUMN IF NOT EXISTS void_queue_pending   INTEGER,
  ADD COLUMN IF NOT EXISTS void_queue_held      INTEGER,
  ADD COLUMN IF NOT EXISTS return_queue_pending INTEGER,
  ADD COLUMN IF NOT EXISTS return_queue_held    INTEGER;

ALTER TABLE device_health
  ADD CONSTRAINT device_health_void_return_queue_bounds
    CHECK (
      (void_queue_pending IS NULL OR void_queue_pending BETWEEN 0 AND 1000000)
      AND (void_queue_held IS NULL OR void_queue_held BETWEEN 0 AND 1000000)
      AND (return_queue_pending IS NULL OR return_queue_pending BETWEEN 0 AND 1000000)
      AND (return_queue_held IS NULL OR return_queue_held BETWEEN 0 AND 1000000)
    ),
  ADD CONSTRAINT device_health_void_queue_consistent
    CHECK ((void_queue_pending IS NULL) = (void_queue_held IS NULL)),
  ADD CONSTRAINT device_health_return_queue_consistent
    CHECK ((return_queue_pending IS NULL) = (return_queue_held IS NULL));

COMMIT;
