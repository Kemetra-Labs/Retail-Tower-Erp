-- RT-454 S1 (RT-50 Gate 7, G7-1) — the product's Tracking Profile on the till.
--
-- [GATED] approval: RT-454 c19474 (owner, 2026-12-02) approved S1 and its contract re-pin; the
-- local migration itself was approved by the owner on 2026-12-03 (recorded on RT-454).
--
-- Numbering: 0074 is `0074_device_event_seq` (RT-1636); this file is 0075, the next free number.
-- No earlier file is altered.
--
-- ## Why
--
-- The catalogue read-down row (`SellableCatalogRow.tracking`, catalog/read-down.yaml) now carries
-- the product's Tracking Profile from the Backend-Core Tenant Catalog. The till must remember it so
-- a later slice can require a lot (and an online Tracked Line Validation) for a `batch` product and
-- refuse a `serial` product. This slice only stores it; selling is unchanged.
--
-- ## Columns (on `products` and `products_staging`, so the promote INSERT … SELECT stays aligned)
--
--   tracking_mode    'none' | 'batch' | 'serial'; DEFAULT 'none' (an absent profile = untracked).
--   expiry_required  0 | 1; 1 only with 'batch' (the read-down mapper enforces it).
--
-- Existing rows default to untracked, which is exactly what the server said before this field was
-- consumed. The next snapshot or delta rewrites every row with its real profile.

ALTER TABLE products
  ADD COLUMN tracking_mode TEXT NOT NULL DEFAULT 'none'
  CHECK (tracking_mode IN ('none', 'batch', 'serial'));
ALTER TABLE products
  ADD COLUMN expiry_required INTEGER NOT NULL DEFAULT 0
  CHECK (expiry_required IN (0, 1));

ALTER TABLE products_staging
  ADD COLUMN tracking_mode TEXT NOT NULL DEFAULT 'none'
  CHECK (tracking_mode IN ('none', 'batch', 'serial'));
ALTER TABLE products_staging
  ADD COLUMN expiry_required INTEGER NOT NULL DEFAULT 0
  CHECK (expiry_required IN (0, 1));
