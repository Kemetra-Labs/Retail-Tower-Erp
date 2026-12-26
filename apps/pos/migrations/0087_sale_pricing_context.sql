-- RTV-20 B5 — what a sale priced from the price list keeps about the till's price list (spec 043 §9.1).
--
-- [GATED: migration] approval: spec 043 §10.4; spec 044 §14.5 B5 (RTV-20). Additive: one nullable column.
--
--   pricing_context_json  the offline pricing setting and the last good price check, frozen when the sale
--                         was finalized, so every upload of the sale says the same. NULL for a sale with no
--                         line from the price list, which is every sale under `legacy` pricing.
--
-- No secrets, no PII, no money.
--
-- ## Rollback
--
-- Ship a later migration with:
--   ALTER TABLE sales DROP COLUMN pricing_context_json;

ALTER TABLE sales ADD COLUMN pricing_context_json TEXT;
