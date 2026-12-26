-- 0201_pricing_sale_revalidation_findings.sql
--
-- RTV-20 B5 (spec 043 §9.3, §10.1, §12.1; spec 044 §14.5 B5). [GATED: migration]
-- PR-12 asynchronous sale price revalidation findings.
--
-- One append-only table recording discrepancies detected after sale capture
-- when comparing what the till charged against the Pricing domain resolver,
-- critical corrections, and reported clock incidents. Evidence only: never
-- fails capture and never mutates a sale fact.
--
-- Deduplication: at most one row per (tenant_id, sale_line_id, kind,
-- COALESCE(critical_revision, 0)), so re-running revalidation or receiving a
-- late `ran_ahead` clock incident converges idempotently.
--
-- RLS: ENABLE + FORCE with tenant SELECT and INSERT policies, the 0198 shape.
--
-- Grants: none here. docs/operations/sql/pricing-revalidation-findings-domain-grants.sql
-- (deploy/README.md step 2); the API refuses to boot without them.
--
-- DATA-LIFECYCLE CLASSIFICATION (§XIV): BUSINESS-CLASS. Opaque ids, closed
-- codes, prices and timestamps. No person. Retention inherits the sales posture.
--
-- Lock impact: ONE transaction, lock_timeout 2s. The new FKs take SHARE ROW
-- EXCLUSIVE on sale_lines and devices until COMMIT (the new table is empty).
--
-- Reversal: the down file refuses while any row exists.

BEGIN;

SET LOCAL lock_timeout = '2s';

CREATE TABLE pricing_sale_line_findings (
  id                         UUID           PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                  UUID           NOT NULL,
  store_id                   UUID           NOT NULL,
  sale_id                    UUID           NOT NULL,
  sale_line_id               UUID           NOT NULL,
  device_id                  UUID           NULL,
  product_id                 UUID           NULL,
  sell_unit                  TEXT           NOT NULL,
  kind                       TEXT           NOT NULL,
  pricing_revision           BIGINT         NULL,
  critical_revision          BIGINT         NULL,
  incident_untrusted_episode BIGINT         NULL,
  sold_unit_price            NUMERIC(19, 4) NOT NULL,
  expected_unit_price        NUMERIC(19, 4) NULL,
  expected_status            TEXT           NULL,
  priced_at                  TIMESTAMPTZ    NOT NULL,
  priced_at_upper            TIMESTAMPTZ    NOT NULL,
  sale_received_at           TIMESTAMPTZ    NOT NULL,
  detected_at                TIMESTAMPTZ    NOT NULL DEFAULT now(),
  CONSTRAINT fk_pricing_sale_line_findings_line
    FOREIGN KEY (sale_line_id, sale_id, tenant_id, store_id)
    REFERENCES sale_lines (id, sale_id, tenant_id, store_id) ON DELETE RESTRICT,
  CONSTRAINT fk_pricing_sale_line_findings_device
    FOREIGN KEY (device_id, tenant_id, store_id)
    REFERENCES devices (id, tenant_id, store_id) ON DELETE RESTRICT,
  CONSTRAINT pricing_sale_line_findings_kind
    CHECK (kind IN (
      'price_mismatch',
      'sold_before_correction',
      'possible_sold_before_correction',
      'early_activation',
      'possible_early_activation',
      'device_clock_ahead'
    )),
  CONSTRAINT pricing_sale_line_findings_pricing_revision
    CHECK (pricing_revision IS NULL OR pricing_revision >= 1),
  CONSTRAINT pricing_sale_line_findings_critical_revision
    CHECK (critical_revision IS NULL OR critical_revision >= 1),
  CONSTRAINT pricing_sale_line_findings_episode
    CHECK (incident_untrusted_episode IS NULL OR incident_untrusted_episode >= 1),
  CONSTRAINT pricing_sale_line_findings_sold_unit_price
    CHECK (sold_unit_price >= 0),
  CONSTRAINT pricing_sale_line_findings_expected_unit_price
    CHECK (expected_unit_price IS NULL OR expected_unit_price >= 0),
  CONSTRAINT pricing_sale_line_findings_critical_iff
    CHECK ((kind IN ('sold_before_correction', 'possible_sold_before_correction')) = (critical_revision IS NOT NULL))
);

CREATE UNIQUE INDEX uq_pricing_sale_line_findings_dedup
  ON pricing_sale_line_findings (tenant_id, sale_line_id, kind, COALESCE(critical_revision, 0));

CREATE INDEX idx_pricing_sale_line_findings_store_detected
  ON pricing_sale_line_findings (tenant_id, store_id, detected_at DESC, id DESC);

CREATE INDEX idx_pricing_sale_line_findings_sale
  ON pricing_sale_line_findings (tenant_id, sale_id);

CREATE FUNCTION pricing_sale_line_findings_append_only() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not permitted', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege',
          HINT = 'Sale price revalidation findings are append-only evidence (RTV-20 B5).';
END
$$;

CREATE TRIGGER pricing_sale_line_findings_append_only_row
  BEFORE UPDATE OR DELETE ON pricing_sale_line_findings
  FOR EACH ROW EXECUTE FUNCTION pricing_sale_line_findings_append_only();

CREATE TRIGGER pricing_sale_line_findings_append_only_truncate
  BEFORE TRUNCATE ON pricing_sale_line_findings
  FOR EACH STATEMENT EXECUTE FUNCTION pricing_sale_line_findings_append_only();

ALTER TABLE pricing_sale_line_findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE pricing_sale_line_findings FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
  -- The empty-GUC CASE guard: '' reads as NULL, never a cast error.
  tenant_match CONSTANT text := 'tenant_id = CASE'
    || ' WHEN current_setting(''app.current_tenant'', true) = '''' THEN NULL'
    || ' ELSE current_setting(''app.current_tenant'', true)::uuid END';
BEGIN
  EXECUTE format('CREATE POLICY %I ON pricing_sale_line_findings FOR SELECT USING (%s)', 'pricing_sale_line_findings_tenant_select', tenant_match);
  EXECUTE format('CREATE POLICY %I ON pricing_sale_line_findings FOR INSERT WITH CHECK (%s)', 'pricing_sale_line_findings_tenant_insert', tenant_match);
END
$$;

COMMIT;
