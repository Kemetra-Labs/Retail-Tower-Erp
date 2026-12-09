-- 0161_sale_line_discount_approver_check -- security audit follow-up, no Jira issue. `[GATED: migration]`.
-- Authorization: owner decision 2026-12-09 (security audit, 'accept and flag'); no Jira issue.
--
-- A line's manual discount (`CaptureSaleLineDiscount`, stored since 0134) carries the till's CLAIM of who
-- authorized it (`discount_authority_source`, `discount_approver_role`, optionally `discount_approver_user_id`);
-- the server never checked it. The sale is still always captured (never refused, no status change), and each
-- discounted line now records the server's verdict on that claim, computed once at the first capture:
--
--   sale_lines.discount_approver_check  verified | approver_not_sent | inactive_membership | not_manager
--                                       | no_store_access
--
--   manager_session  the approver is the sale's Transaction Operator (`sales.created_by`); that user's standing
--                    in the sale's tenant and store at capture: `verified`, or why not;
--   cashier_approval the server does not know the approver: `approver_not_sent` (a neutral fact, not an alarm),
--                    unless the till sent `approverUserId`, whose standing is then checked the same way.
--
-- NULL means no manual discount, or a line captured before this migration ("not recorded"); a value only with a
-- recorded discount. No backfill: a standing read now would not be the standing at capture.
--
-- Server-derived: never part of the payload hash, never accepted from the request. Frozen at first capture: a
-- replay reads it back. Columns only: no new table, so tools/module-boundaries/module-map.json, the RLS policies
-- (sale_lines is FORCE ROW LEVEL SECURITY with tenant-only policies, 0012) and the domain grants are unchanged:
-- the domain role's table-level SELECT and INSERT cover the new column, and sale_lines still has no UPDATE grant,
-- so the verdict is never rewritten.
--
-- The CHECK is added NOT VALID: every existing row has NULL in the new column, so a validating scan of the hot
-- sale_lines table under the lock would prove nothing; new rows are checked.
--
-- Locks: ALTER TABLE takes ACCESS EXCLUSIVE on sale_lines for the catalog change only (a nullable column without
-- a default never rewrites the table); lock_timeout 2 s.
-- Rollback: 0161_sale_line_discount_approver_check.down.sql (refuses while any recorded verdict would be lost).

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE sale_lines
  ADD COLUMN IF NOT EXISTS discount_approver_check text;

-- Only on a recorded discount, and only the server's closed vocabulary.
ALTER TABLE sale_lines
  DROP CONSTRAINT IF EXISTS sale_lines_discount_approver_check_allowed;
ALTER TABLE sale_lines
  ADD CONSTRAINT sale_lines_discount_approver_check_allowed
  CHECK (discount_approver_check IS NULL
      OR (discount_kind IS NOT NULL
      AND discount_approver_check IN ('verified', 'approver_not_sent', 'inactive_membership', 'not_manager',
                                      'no_store_access'))) NOT VALID;

COMMIT;
