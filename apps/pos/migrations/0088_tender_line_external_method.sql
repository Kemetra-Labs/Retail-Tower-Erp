-- RTV-170 — `payment_tender_lines.external_method`: how an outside payment was made, when it was
-- not the card machine.
--
-- A mobile wallet or InstaPay payment is recorded the way a card one is: the customer pays outside
-- the till, the amount is exact, and a payment the till could not record is held (RTV-116). So the
-- line stays `external_card_terminal`, every rule for that type applies unchanged, and this column
-- says which of the two it was. NULL means the card machine.
--
-- ## What it changes (no rebuild)
--
-- One nullable column, NULL on every existing row, which is right for them: a shipped till could
-- only record a card there. The CHECK keeps the column off cash and voucher lines.
--
-- A later `payment_tender_lines` rebuild MUST carry this column in its explicit column list.
--
-- ## Rollback
--
-- An older till would read a wallet or InstaPay line as a card. Finish and send every sale with a
-- value here first, then `ALTER TABLE ... DROP COLUMN`.

ALTER TABLE payment_tender_lines ADD COLUMN external_method TEXT NULL
  CHECK (external_method IS NULL
         OR (tender_type = 'external_card_terminal'
             AND external_method IN ('mobile_wallet', 'instapay')));
