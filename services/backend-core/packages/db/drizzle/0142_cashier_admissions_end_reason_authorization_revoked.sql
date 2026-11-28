-- 0142_cashier_admissions_end_reason_authorization_revoked.sql — Jira RT-1619 (decisions D1 to D5 of RT-1618),
-- `[GATED: migration]` (owner approval: RT-1619 comment 19264, "Approve as scoped").
--
-- A cashier whose authorization is lost (membership revoked, role changed away from `store_staff`, store scope
-- removed, store or tenant deleted) has their live admissions ended in the same transaction as that change. The end
-- needs its own reason, so a reader (the operator-attribution verifier, support) can tell "the cashier lost their
-- authorization at this instant" from a device end, a takeover and an expiry. No other reason is reused.
--
-- This file widens ONE CHECK and nothing else: no column, no index, no backfill, no new table (so no grant and no
-- module-map change). `cashier_admissions_ended_has_reason` (ended_at and end_reason are both NULL or both set) is
-- untouched. A CHECK is the widest object that can fail on a row: every existing row carries NULL or one of the three
-- old reasons, so the new CHECK holds for all of them and the validation scan cannot refuse one. cashier_admissions is
-- a small operational table (one live row per cashier plus short history), so the ACCESS EXCLUSIVE lock of the swap is
-- brief; lock_timeout 2s makes a blocked swap fail instead of queueing behind a long transaction.
--
-- Re-runnable: DROP CONSTRAINT IF EXISTS before the ADD.

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE cashier_admissions DROP CONSTRAINT IF EXISTS cashier_admissions_end_reason_valid;
ALTER TABLE cashier_admissions
  ADD CONSTRAINT cashier_admissions_end_reason_valid
  CHECK (end_reason IS NULL OR end_reason IN ('device_end', 'takeover', 'expired', 'authorization_revoked'));

COMMIT;
