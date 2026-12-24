-- RTV-102 — `payment_tender_lines.voucher_redeem_operator_user_id`: the till remembers that it asked
-- the server to redeem a voucher, before the answer comes.
--
-- Design: `docs/design/vnext/33-voucher-payment-safe.md` §3.1. Written just before the redeem request
-- leaves. Not null means the voucher may have been used, whether or not an answer came back. It holds
-- the cashier's `users.id` that was sent, because the server gives the same answer again only for the
-- same key and the same body. It is an id, never a name, and never leaves the main process except in
-- that request.
--
-- ## What it changes (no rebuild)
--
-- One nullable column, NULL on every existing row: no voucher was ever redeemed by a shipped till, so
-- "never asked" is right for them. The CHECK follows the other voucher columns of 0014.
--
-- A later `payment_tender_lines` rebuild MUST carry this column in its explicit column list.
--
-- ## Rollback
--
-- Settle or release every line with a value here first, then `ALTER TABLE ... DROP COLUMN`.

ALTER TABLE payment_tender_lines ADD COLUMN voucher_redeem_operator_user_id TEXT NULL
  CHECK (voucher_redeem_operator_user_id IS NULL OR tender_type = 'internal_voucher');
