-- 0198_sale_pricing_capture.sql
--
-- RTV-20 B5 (spec 043 §9.1, G4-11; successor of RT-1486). [GATED: migration]
-- The contract is `pos-sales/sales.yaml` 1.33.0-draft:
-- `CaptureSaleLine.pricingCapture` and `CaptureSaleRequest.pricingContext`.
--
-- Two new tables, the evidence the till sends about how it priced a sale, stored
-- VERBATIM at capture for later price revalidation:
--   sale_line_pricing_capture  at most one row per sale line;
--   sale_pricing_context       at most one row per sale.
-- Both are APPEND-ONLY for every role, like 0122: a sale fact is never changed.
--
-- What they do NOT check (by design): the contract's three rules across fields.
-- A sale is never refused over them; revalidation reports them.
--
-- RLS: ENABLE + FORCE with tenant SELECT and INSERT policies, the 0122 shape.
--
-- Grants: none here. docs/operations/sql/sale-pricing-capture-domain-grants.sql
-- (deploy/README.md step 2); the API refuses to boot without them.
--
-- DATA-LIFECYCLE CLASSIFICATION (§XIV): BUSINESS-CLASS. Times, enums and small
-- counters of the till. No person. Retention inherits the sales posture.
--
-- Lock impact: ONE transaction, lock_timeout 2s. The new FKs take SHARE ROW
-- EXCLUSIVE on sales and sale_lines until COMMIT (the new tables are empty).
--
-- Reversal: the down file refuses while any row exists.

BEGIN;

SET LOCAL lock_timeout = '2s';

CREATE TABLE sale_line_pricing_capture (
  sale_line_id      UUID         PRIMARY KEY,
  sale_id           UUID         NOT NULL,
  tenant_id         UUID         NOT NULL,
  store_id          UUID         NOT NULL,
  priced_at         TIMESTAMPTZ  NOT NULL,
  priced_at_upper   TIMESTAMPTZ  NOT NULL,
  time_basis_epoch  BIGINT       NOT NULL,
  stale             BOOLEAN      NOT NULL,
  clock_state       TEXT         NOT NULL,
  untrusted_episode BIGINT       NULL,
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT fk_sale_line_pricing_capture_line
    FOREIGN KEY (sale_line_id, sale_id, tenant_id, store_id)
    REFERENCES sale_lines (id, sale_id, tenant_id, store_id) ON DELETE RESTRICT,
  CONSTRAINT sale_line_pricing_capture_values CHECK (
    time_basis_epoch >= 0
    AND clock_state IN ('anchored', 'unverified', 'suspect')
    AND (untrusted_episode IS NULL OR untrusted_episode >= 1))
);

CREATE INDEX idx_sale_line_pricing_capture_tenant_sale
  ON sale_line_pricing_capture (tenant_id, sale_id);

CREATE TABLE sale_pricing_context (
  sale_id               UUID         PRIMARY KEY,
  tenant_id             UUID         NOT NULL,
  store_id              UUID         NOT NULL,
  applied_revision      BIGINT       NULL,
  stale                 BOOLEAN      NOT NULL,
  clock_state           TEXT         NOT NULL,
  offline_mode          TEXT         NOT NULL,
  last_pricing_check_at TIMESTAMPTZ  NULL,
  created_at            TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT fk_sale_pricing_context_sale
    FOREIGN KEY (sale_id, tenant_id, store_id)
    REFERENCES sales (id, tenant_id, store_id) ON DELETE RESTRICT,
  CONSTRAINT sale_pricing_context_values CHECK (
    (applied_revision IS NULL OR applied_revision >= 1)
    AND clock_state IN ('anchored', 'unverified', 'suspect')
    AND offline_mode IN ('allow_cached', 'deny_if_stale', 'online_only'))
);

CREATE INDEX idx_sale_pricing_context_tenant ON sale_pricing_context (tenant_id, sale_id);

CREATE FUNCTION sale_pricing_capture_append_only() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not permitted', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege',
          HINT = 'What a till recorded about a sale''s pricing is a frozen sale fact (RTV-20 B5).';
END
$$;

DO $$
DECLARE
  -- The empty-GUC CASE guard: '' reads as NULL, never a cast error.
  tenant_match CONSTANT text := 'tenant_id = CASE'
    || ' WHEN current_setting(''app.current_tenant'', true) = '''' THEN NULL'
    || ' ELSE current_setting(''app.current_tenant'', true)::uuid END';
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sale_line_pricing_capture', 'sale_pricing_context'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sale_pricing_capture_append_only()', t || '_append_only_row', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION sale_pricing_capture_append_only()', t || '_append_only_truncate', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (%s)', t || '_tenant_select', t, tenant_match);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (%s)', t || '_tenant_insert', t, tenant_match);
  END LOOP;
END
$$;

COMMIT;
