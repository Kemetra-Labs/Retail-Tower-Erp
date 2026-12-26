-- 0199_sale_tender_transfer_methods.sql
--
-- RTV-170 — `[GATED: contract, migration]`. Mobile wallet and InstaPay as sale
-- tenders: the customer paid from a phone and the cashier recorded it. No
-- payment provider is called. Applying it to a lab or live database is NOT
-- authorized by this file.
--
-- Source-of-truth artifacts:
--   - packages/contracts/openapi/pos-sales/sales.yaml (`SaleTender`,
--     `CreditReversalRefundTender`, 1.34.0-draft)
--   - packages/db/src/schema/sales/sale-tenders.ts, sale-credit-reversals.ts
--   - packages/db/__tests__/migration/0199-sale-tender-transfer-methods.spec.ts
--
-- Changes: four CHECKs, each widened. On `sale_tenders` and on
-- `sale_credit_reversal_tenders` (a credit void mirrors each sale tender):
--   1. *_method_valid gains `mobile_wallet` and `instapay`;
--   2. *_reference_card_only also lets those two carry a `reference`. It keeps
--      its name: `cash` and `voucher` still never carry one.
--
-- ---------------------------------------------------------------------------
-- DATA-LIFECYCLE CLASSIFICATION (SI-012 / section XIV), re-reviewed for RTV-170
-- ---------------------------------------------------------------------------
-- A new payment method re-triggers SI-012 (0033). sale_tenders stays
-- BUSINESS-CLASS with a payment-method attribute. `reference` holds the last 1
-- to 6 characters of the transfer's own number, the same shape as a card
-- terminal reference: too short for a phone number, an account or a payment
-- address, none of which is stored. Retention is unchanged.
--
-- Lock impact: ONE transaction, lock_timeout 2s, ACCESS EXCLUSIVE on the two
-- tables for a catalogue change only. Each new CHECK is a superset of the old
-- one, so every stored row satisfies it, and it is added NOT VALID so no row
-- is scanned under the lock. No table rewrite, no index, no backfill.
-- Grants: none.
--
-- Deploy window: none. Apply before the API that accepts the methods. Nothing
-- writes one until `POS_SALE_TRANSFER_TENDER_ENABLED` is turned on (default
-- off), after the Connector knows both methods.
--
-- Reversal: the .down.sql REFUSES while any such tender is stored.

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE sale_tenders DROP CONSTRAINT sale_tenders_method_valid;
ALTER TABLE sale_tenders
  ADD CONSTRAINT sale_tenders_method_valid
    CHECK (method IN ('cash', 'card_external', 'voucher', 'mobile_wallet', 'instapay')) NOT VALID;

ALTER TABLE sale_tenders DROP CONSTRAINT sale_tenders_reference_card_only;
ALTER TABLE sale_tenders
  ADD CONSTRAINT sale_tenders_reference_card_only
    CHECK (reference IS NULL
           OR (method IN ('card_external', 'mobile_wallet', 'instapay') AND reference ~ '^[A-Z0-9]{1,6}$')) NOT VALID;

ALTER TABLE sale_credit_reversal_tenders DROP CONSTRAINT sale_credit_reversal_tenders_method_valid;
ALTER TABLE sale_credit_reversal_tenders
  ADD CONSTRAINT sale_credit_reversal_tenders_method_valid
    CHECK (method IN ('cash', 'card_external', 'voucher', 'mobile_wallet', 'instapay')) NOT VALID;

ALTER TABLE sale_credit_reversal_tenders DROP CONSTRAINT sale_credit_reversal_tenders_reference_card_only;
ALTER TABLE sale_credit_reversal_tenders
  ADD CONSTRAINT sale_credit_reversal_tenders_reference_card_only
    CHECK (reference IS NULL
           OR (method IN ('card_external', 'mobile_wallet', 'instapay') AND reference ~ '^[A-Z0-9]{1,6}$')) NOT VALID;

COMMIT;
