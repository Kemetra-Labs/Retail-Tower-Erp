-- 0195_posting_resolution_vat_treatment.sql
--
-- RTV-133 (RTV-31 slice 6a, part 4): keep the VAT category of each sale line's
-- product with the rest of the line's frozen ERP resolution, so that a later
-- change of the product does not touch a sale whose resolution is written.
-- [GATED] migration, authorized in the scope of RTV-133.
--
-- Change, on erpnext_posting_resolution (one row per intent, version and sale
-- line):
--   vat_treatment TEXT NULL: the category of the line's product when the
--   version was written, the store's override before the product's own:
--   `standard` | `zero_rated` | `exempt` | `other` | `unclassified`. NULL is
--   "never recorded": a row written before this migration or by the code of
--   before it, and a reversal's copy of such a row; every reader treats NULL as
--   `unclassified`. No backfill: what the product was at the time is not known.
--
-- Nothing shows the value until RT_VAT_LINE_TREATMENT_ENABLED is `true`, but the
-- new code names the column in its reads and writes whatever the switch says.
--
-- DATA-LIFECYCLE CLASSIFICATION (§XIV): BUSINESS-CLASS. A closed category; no
-- PII, no money.
-- Grants: none. The table's existing SELECT + INSERT grants cover the column.
-- The domain role already reads tenant_products and store_product_overrides.
-- Lock impact: ACCESS EXCLUSIVE for one nullable ADD COLUMN with no default
-- (catalog-only) and a NOT VALID CHECK (no scan); it commits at once. The
-- VALIDATE then scans under SHARE UPDATE EXCLUSIVE, which does not block reads
-- or writes. Every existing row is NULL, so it cannot fail.
-- Deploy order: migrate before the new api and worker, which need the column.
-- Reversible via 0195_posting_resolution_vat_treatment.down.sql.
BEGIN;
ALTER TABLE erpnext_posting_resolution
  ADD COLUMN vat_treatment TEXT;
ALTER TABLE erpnext_posting_resolution
  ADD CONSTRAINT erpnext_posting_resolution_vat_treatment_valid
    CHECK (vat_treatment IS NULL
           OR vat_treatment IN ('standard', 'zero_rated', 'exempt', 'other', 'unclassified')) NOT VALID;
COMMIT;
ALTER TABLE erpnext_posting_resolution
  VALIDATE CONSTRAINT erpnext_posting_resolution_vat_treatment_valid;
