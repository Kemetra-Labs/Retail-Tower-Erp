-- 0199_sale_tender_transfer_methods.down.sql - reverses
-- 0199_sale_tender_transfer_methods.sql (RTV-170).
--
-- Restores the 0099 / 0107 method CHECKs and the 0033 / 0054 reference CHECKs.
-- SAFETY (fail closed): each narrower CHECK is added VALIDATED, so this FAILS,
-- naming the constraint, while any `mobile_wallet` or `instapay` tender is
-- stored, and nothing changes: such a row says how a sale was paid and must not
-- be silently rewritten. Constraint validation is not subject to row-level
-- security, so it sees every tenant's rows. Turn
-- `POS_SALE_TRANSFER_TENDER_ENABLED` off first, so no new one is written.

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE sale_credit_reversal_tenders DROP CONSTRAINT sale_credit_reversal_tenders_method_valid;
ALTER TABLE sale_credit_reversal_tenders
  ADD CONSTRAINT sale_credit_reversal_tenders_method_valid
    CHECK (method IN ('cash', 'card_external', 'voucher'));

ALTER TABLE sale_credit_reversal_tenders DROP CONSTRAINT sale_credit_reversal_tenders_reference_card_only;
ALTER TABLE sale_credit_reversal_tenders
  ADD CONSTRAINT sale_credit_reversal_tenders_reference_card_only
    CHECK (reference IS NULL OR (method = 'card_external' AND reference ~ '^[A-Z0-9]{1,6}$'));

ALTER TABLE sale_tenders DROP CONSTRAINT sale_tenders_method_valid;
ALTER TABLE sale_tenders
  ADD CONSTRAINT sale_tenders_method_valid CHECK (method IN ('cash', 'card_external', 'voucher'));

ALTER TABLE sale_tenders DROP CONSTRAINT sale_tenders_reference_card_only;
ALTER TABLE sale_tenders
  ADD CONSTRAINT sale_tenders_reference_card_only
    CHECK (reference IS NULL OR (method = 'card_external' AND reference ~ '^[A-Z0-9]{1,6}$'));

COMMIT;
