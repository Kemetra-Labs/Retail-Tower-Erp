-- 0192_erpnext_item_setup — Jira RTV-147 slice 2 (`[GATED: migration]`). Storage for giving a product its ERPNext Item.
-- Contracts: erpnext-connector/item-setup-feed.yaml and console-item-setup.openapi.yaml, both 1.0.0-draft.
--
--   erpnext_item_setup_settings   One row per tenant that ever chose: `off`, `check` (look only) or `create`. No row is
--                                 `off`, so nothing changes for any tenant. `create` holds who approved it and when.
--   erpnext_item_setup_requests   One piece of work for the Connector, with its fixed lines. At most one `open` per
--                                 tenant. A `create` request keeps the approver, and is kept: it proves what was asked.
--   erpnext_item_setup_products   One state per product: the last answer and the product as it was then, the unit a person
--                                 chose, and when a person asked for a new look.
--   erpnext_item_map              `suggestion_source` also takes `created`: an Item the Connector created and that carries
--                                 the product's own reference.
--
-- Isolation: ENABLE + FORCE RLS with tenant policies (the empty-GUC CASE of 0154): SELECT, INSERT and UPDATE on the three
-- tables, DELETE on the requests (old ones are pruned). Only a platform admin's transaction may write the `create`
-- setting, so a tenant's own user can never approve creation.
--
-- Grants: none here. docs/operations/sql/item-setup-domain-grants.sql grants the domain role in deploy/README.md step 2;
-- the API refuses to boot without them (DOMAIN_REQUIRED_GRANTS).
--
-- DATA-LIFECYCLE CLASSIFICATION (SI-012 / §XIV): BUSINESS-CLASS. Product names, codes and units, ERPNext Item codes and
-- names, user ids and instants. No secret, no price and no personal data.
--
-- Locks: ONE transaction, lock_timeout 5s. The new tables are empty; their foreign keys take SHARE ROW EXCLUSIVE on tenants
-- and tenant_products until COMMIT. The new CHECK scans erpnext_item_map (one row per linked product) under ACCESS EXCLUSIVE.
-- On a timeout nothing is applied.
--
-- Rollback: 0192_erpnext_item_setup.down.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE erpnext_item_map
  DROP CONSTRAINT erpnext_item_map_suggestion_source_valid,
  ADD CONSTRAINT erpnext_item_map_suggestion_source_valid
    CHECK (suggestion_source IN ('barcode', 'item_code', 'manual', 'created'));

CREATE TABLE erpnext_item_setup_settings (
  tenant_id    UUID         PRIMARY KEY REFERENCES tenants(id) ON DELETE RESTRICT,
  mode         TEXT         NOT NULL,
  changed_by   UUID         NOT NULL,
  changed_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  approved_by  UUID,
  approved_at  TIMESTAMPTZ,
  CONSTRAINT erpnext_item_setup_settings_mode CHECK (mode IN ('off', 'check', 'create')),
  CONSTRAINT erpnext_item_setup_settings_approval CHECK (
    num_nonnulls(approved_by, approved_at) = CASE WHEN mode = 'create' THEN 2 ELSE 0 END)
);

CREATE TABLE erpnext_item_setup_requests (
  id            UUID         PRIMARY KEY,
  tenant_id     UUID         NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  kind          TEXT         NOT NULL,
  status        TEXT         NOT NULL DEFAULT 'open',
  -- [{productRef, product: {name, identifiers, trackingMode, expiryRequired, units}, itemCode?}]. Never changed.
  lines         JSONB        NOT NULL,
  approved_by   UUID,
  requested_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ  NOT NULL,
  -- The report. `reported_at` is this clock; `observed_at` is the Connector's.
  reported_at   TIMESTAMPTZ,
  observed_at   TIMESTAMPTZ,
  failure_code  TEXT,
  report_hash   CHAR(64),
  CONSTRAINT erpnext_item_setup_requests_kind CHECK (kind IN ('look', 'create')),
  -- `expired`: no report came in time. Its report is still accepted if it arrives.
  CONSTRAINT erpnext_item_setup_requests_status CHECK (status IN ('open', 'expired', 'completed', 'failed')),
  CONSTRAINT erpnext_item_setup_requests_lines CHECK (
    CASE WHEN jsonb_typeof(lines) = 'array' THEN jsonb_array_length(lines) BETWEEN 1 AND 100 ELSE false END),
  CONSTRAINT erpnext_item_setup_requests_approval CHECK ((kind = 'create') = (approved_by IS NOT NULL)),
  CONSTRAINT erpnext_item_setup_requests_expiry CHECK (expires_at > requested_at),
  CONSTRAINT erpnext_item_setup_requests_report_whole CHECK (
    num_nonnulls(reported_at, observed_at, report_hash) = CASE WHEN status IN ('completed', 'failed') THEN 3 ELSE 0 END),
  CONSTRAINT erpnext_item_setup_requests_failure CHECK (
    (status = 'failed') = (failure_code IS NOT NULL)
    AND (failure_code IS NULL OR failure_code IN ('not_ready', 'read_failed')))
);

CREATE UNIQUE INDEX uq_erpnext_item_setup_requests_open
  ON erpnext_item_setup_requests (tenant_id) WHERE status = 'open';
CREATE INDEX ix_erpnext_item_setup_requests_newest
  ON erpnext_item_setup_requests (tenant_id, requested_at DESC, id DESC);

CREATE TABLE erpnext_item_setup_products (
  tenant_id       UUID         NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  product_id      UUID         NOT NULL,
  -- The last answer, and the product as it was offered then. NULL when nobody looked yet.
  outcome         TEXT,
  reason          TEXT,
  product         JSONB,
  -- What a person is shown: [{itemCode, itemName, matchedBy}].
  candidates      JSONB        NOT NULL DEFAULT '[]'::jsonb,
  checked_at      TIMESTAMPTZ,
  -- The unit a person chose; used only while the product has no stock record.
  unit            TEXT,
  unit_chosen_by  UUID,
  unit_chosen_at  TIMESTAMPTZ,
  -- A person asked for a new look. It also releases links retired before it.
  asked_by        UUID,
  asked_at        TIMESTAMPTZ,
  PRIMARY KEY (tenant_id, product_id),
  CONSTRAINT erpnext_item_setup_products_product_fk FOREIGN KEY (product_id, tenant_id)
    REFERENCES tenant_products (id, tenant_id) ON DELETE RESTRICT,
  -- `none`: no Item exists and nothing stands in the way. `not_reached`: to be asked again.
  CONSTRAINT erpnext_item_setup_products_outcome CHECK (outcome IN ('none', 'linked', 'suggested', 'held', 'not_reached')),
  CONSTRAINT erpnext_item_setup_products_reason CHECK (
    (outcome IS NOT DISTINCT FROM 'held') = (reason IS NOT NULL) AND char_length(reason) BETWEEN 1 AND 60),
  CONSTRAINT erpnext_item_setup_products_answer CHECK (
    num_nonnulls(outcome, product, checked_at) IN (0, 3)),
  CONSTRAINT erpnext_item_setup_products_candidates CHECK (jsonb_typeof(candidates) = 'array'),
  CONSTRAINT erpnext_item_setup_products_unit CHECK (
    num_nonnulls(unit, unit_chosen_by, unit_chosen_at) IN (0, 3) AND char_length(unit) BETWEEN 1 AND 32),
  CONSTRAINT erpnext_item_setup_products_asked CHECK (num_nonnulls(asked_by, asked_at) IN (0, 2))
);

DO $$
DECLARE
  t text;
  own constant text := $p$tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END$p$;
  allowed text;
BEGIN
  FOREACH t IN ARRAY ARRAY['erpnext_item_setup_settings', 'erpnext_item_setup_requests', 'erpnext_item_setup_products'] LOOP
    allowed := own;
    IF t = 'erpnext_item_setup_settings' THEN
      allowed := own || $p$ AND (mode <> 'create' OR current_setting('app.is_platform_admin', true) = 'true')$p$;
    END IF;
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (%s)', t || '_tenant_read', t, own);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (%s)', t || '_tenant_insert', t, allowed);
    EXECUTE format('CREATE POLICY %I ON %I FOR UPDATE USING (%s) WITH CHECK (%s)', t || '_tenant_update', t, own, allowed);
  END LOOP;
  EXECUTE format('CREATE POLICY erpnext_item_setup_requests_tenant_delete ON erpnext_item_setup_requests FOR DELETE USING (%s)', own);
END
$$;

COMMIT;
