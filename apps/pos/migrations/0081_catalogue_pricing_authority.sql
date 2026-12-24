-- RTV-20 B4 — the catalogue side of the pricing switch (spec 043 §5.2, spec 044 §7.2 and §7.3,
-- `catalog/read-down.yaml` 1.3.0-draft).
--
-- [GATED: migration] approval: RTV-20 slice B4. Additive: two new tables that ship empty and one new
-- column that ships NULL. No existing row changes.
--
-- ## products_unpriced, products_unpriced_staging
--
-- Active products without a current price: the columns of `products` without `price_minor`. They are
-- not rows of `products`, because every reader of that table sells or shows its price: a row there
-- with no price, or with 0 and a flag, could be sold for nothing by one reader that forgot to look.
-- A product is in one of the two tables, never in both. The barcodes of both are in `product_barcodes`.
--
-- ## catalogue_sync_state.pricing_authority
--
-- The pricing authority the promoted snapshot was served under. It is the till's own authority for
-- selling, and is written in the same transaction as the rows it describes. NULL means `legacy`:
-- every catalogue from before this column.
--
-- No secrets, no PII.
--
-- ## Rollback
--
-- Ship a later migration with:
--   DROP TABLE IF EXISTS products_unpriced;
--   DROP TABLE IF EXISTS products_unpriced_staging;
--   ALTER TABLE catalogue_sync_state DROP COLUMN pricing_authority;

CREATE TABLE IF NOT EXISTS products_unpriced (
  product_id            TEXT    NOT NULL PRIMARY KEY,
  tenant_id             TEXT    NOT NULL,
  branch_id             TEXT    NOT NULL,
  sku                   TEXT    NOT NULL,
  sku_norm              TEXT    NOT NULL,
  name_ar               TEXT    NOT NULL,
  name_en               TEXT,
  name_fold             TEXT    NOT NULL,
  aliases_json          TEXT,
  alias_fold            TEXT,
  tax_category          TEXT    NOT NULL,
  unit_pack_label       TEXT,
  active                INTEGER NOT NULL CHECK (active IN (0, 1)),
  controlled_substance  INTEGER NOT NULL CHECK (controlled_substance IN (0, 1)),
  prescription_required INTEGER NOT NULL CHECK (prescription_required IN (0, 1)),
  tracking_mode         TEXT    NOT NULL CHECK (tracking_mode IN ('none', 'batch', 'serial')),
  expiry_required       INTEGER NOT NULL CHECK (expiry_required IN (0, 1)),
  row_version           TEXT    NOT NULL,
  created_at            TEXT    NOT NULL,
  updated_at            TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS products_unpriced_staging (
  product_id            TEXT    NOT NULL PRIMARY KEY,
  tenant_id             TEXT    NOT NULL,
  branch_id             TEXT    NOT NULL,
  sku                   TEXT    NOT NULL,
  sku_norm              TEXT    NOT NULL,
  name_ar               TEXT    NOT NULL,
  name_en               TEXT,
  name_fold             TEXT    NOT NULL,
  aliases_json          TEXT,
  alias_fold            TEXT,
  tax_category          TEXT    NOT NULL,
  unit_pack_label       TEXT,
  active                INTEGER NOT NULL CHECK (active IN (0, 1)),
  controlled_substance  INTEGER NOT NULL CHECK (controlled_substance IN (0, 1)),
  prescription_required INTEGER NOT NULL CHECK (prescription_required IN (0, 1)),
  tracking_mode         TEXT    NOT NULL CHECK (tracking_mode IN ('none', 'batch', 'serial')),
  expiry_required       INTEGER NOT NULL CHECK (expiry_required IN (0, 1)),
  row_version           TEXT    NOT NULL,
  created_at            TEXT    NOT NULL,
  updated_at            TEXT    NOT NULL
);

ALTER TABLE catalogue_sync_state
  ADD COLUMN pricing_authority TEXT CHECK (pricing_authority IN ('legacy', 'pricing'));
