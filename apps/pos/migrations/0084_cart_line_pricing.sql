-- RTV-20 B4 — what a cart line sold from the price list was priced from (spec 043 §9.1).
--
-- [GATED: migration] approval: spec 043 §10.4, RTV-20 slice B4. Additive: one new table that ships empty
-- and one index. No existing table changes, and a till under `legacy` pricing never writes a row.
--
-- ## cart_line_pricing
--
-- One row per cart line priced from the price list; a line priced from the catalogue has none. It is
-- written in the same transaction as its line.
--
--   source_scope … pricing_revision  the segment's provenance, exactly as served
--   priced_at_ms, priced_at_upper_ms the trusted instant that chose the segment, and the latest instant it
--                                    could really have been; equal while the clock is anchored
--   stale, clock_state, untrusted_episode
--                                    what the till knew when it priced the line (spec 043 §7.1, §4.2)
--
-- No secrets, no PII.
--
-- ## idx_products_unpriced_tenant_sku_norm
--
-- Under `pricing` a scan reads `products_unpriced` beside `products`, so it needs the same index.
--
-- ## Rollback
--
-- Ship a later migration with:
--   DROP TABLE IF EXISTS cart_line_pricing;
--   DROP INDEX IF EXISTS idx_products_unpriced_tenant_sku_norm;

CREATE TABLE IF NOT EXISTS cart_line_pricing (
  line_id            TEXT    NOT NULL PRIMARY KEY,
  source_scope       TEXT    NOT NULL CHECK (source_scope IN ('book', 'zone', 'store')),
  price_event_id     TEXT    NOT NULL,
  price_kind         TEXT    NOT NULL,
  pricing_revision   INTEGER NOT NULL,
  time_basis_epoch   INTEGER NOT NULL,
  priced_at_ms       INTEGER NOT NULL,
  priced_at_upper_ms INTEGER NOT NULL CHECK (priced_at_upper_ms >= priced_at_ms),
  stale              INTEGER NOT NULL CHECK (stale IN (0, 1)),
  clock_state        TEXT    NOT NULL CHECK (clock_state IN ('anchored', 'unverified', 'suspect')),
  untrusted_episode  INTEGER,
  CHECK ((clock_state = 'anchored') = (untrusted_episode IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_products_unpriced_tenant_sku_norm
  ON products_unpriced (tenant_id, sku_norm)
  WHERE active = 1;
