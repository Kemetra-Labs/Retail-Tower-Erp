-- 0142_cashier_admissions_end_reason_authorization_revoked.sql — Jira RT-1619 (decisions D1 to D5 of RT-1618),
-- `[GATED: migration]` (owner approval: RT-1619 comment 19264, "Approve as scoped").
--
-- A cashier whose authorization is lost (membership revoked, role changed away from `store_staff`, store access
-- removed, store or tenant deleted) has their live admissions ended in the same transaction as that change. The end
-- needs its own reason, so a reader (the operator-attribution verifier, the quarantine repair, support) can tell "the
-- cashier lost their authorization at this instant" from a device end, a takeover and an expiry. No other reason is
-- reused.
--
-- This file widens ONE CHECK and nothing else: no column, no index, no backfill, no new table (so no grant and no
-- module-map change). `cashier_admissions_ended_has_reason` (ended_at and end_reason are both NULL or both set) is
-- untouched. Every existing row carries NULL or one of the three old reasons, so the new CHECK holds for all of them.
--
-- Lock discipline (the 0109 / 0139 pattern): one short transaction under lock_timeout 2s swaps the CHECK in as
-- NOT VALID, which skips the full-table scan under ACCESS EXCLUSIVE and still applies to every new insert and update;
-- the VALIDATE runs in its own transaction (SHARE UPDATE EXCLUSIVE: reads and writes continue), so a long admission
-- history never blocks an admit or a renewal. A CHECK validation reads the table directly (it is not subject to RLS).
--
-- Re-runnable: DROP CONSTRAINT IF EXISTS before the ADD, and VALIDATE on an already valid constraint is a no-op.

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE cashier_admissions DROP CONSTRAINT IF EXISTS cashier_admissions_end_reason_valid;
ALTER TABLE cashier_admissions
  ADD CONSTRAINT cashier_admissions_end_reason_valid
  CHECK (end_reason IS NULL OR end_reason IN ('device_end', 'takeover', 'expired', 'authorization_revoked')) NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE cashier_admissions VALIDATE CONSTRAINT cashier_admissions_end_reason_valid;

COMMIT;
