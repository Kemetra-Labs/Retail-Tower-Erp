-- 0156_tenant_vat_setting — Jira RT-1694 slice 2 (W10 I-9b), `[GATED: migration]`. Owner decision RT-1685
-- (comment 19678): a per-tenant "VAT registered" switch, default off; plan Confluence 105807873 section 3 item 6.
-- Contract: tenant-vat-setting.openapi.yaml 1.0.0-draft and provisioning-feed.yaml 1.3.0-draft "VAT switch"
-- (RT-1694 slice 1).
--
-- Changes:
--   1. tenant_vat_setting_revisions: the switch's immutable revisions (append-only: SELECT and INSERT policies
--      only, no UPDATE or DELETE). The tenant's value is its latest revision, or false when it has none (a
--      Backend-Core constant, not a row). BUSINESS-class: a boolean, a short no-PII reason and an actor id.
--   2. erp_provisioning_request:
--      - vat_registered / vat_revision_id: the value a `tenant.provision` or `tenant.vat.apply` request carries to
--        the site (both NULL on every other kind and on every existing row); vat_revision_id NULL with
--        vat_registered set is the never-set default. The revision is a same-tenant composite FK.
--      - kind gains `tenant.vat.apply` (reserved in the contract: nothing creates such a row until the RT-1694
--        runtime and the Connector handler ship and the kind is switched on).
--      - the routing CHECK: a `tenant.vat.apply` request is routed to its site's host exactly as a
--        `credential.rotate` one (`routed_host_label` present), names its registration, and always carries
--        `vat_registered`; `rotation_trigger` stays `credential.rotate` only.
--   The one-open-`tenant.vat.apply`-per-tenant index is 0157 (built CONCURRENTLY).
--
-- DDL only, no backfill: every new column starts NULL and the new table starts empty, so no FORCE-RLS backfill.
--
-- Lock discipline (the 0109 / 0136 pattern): one short transaction for the new table, one for the request table
-- under lock_timeout 2s with every CHECK and the FK added NOT VALID (no scan); each VALIDATE in its own transaction
-- (SHARE UPDATE EXCLUSIVE: reads and writes continue). Every existing row has a NULL VAT pair and an existing kind,
-- so validation always passes.
--
-- Re-runnable: every CREATE / ADD COLUMN is IF NOT EXISTS and every constraint or policy is dropped IF EXISTS first.
-- Rollback: 0156_tenant_vat_setting.down.sql, after 0157 down. It refuses while any revision or any request carrying
-- a VAT value exists.

-- 1. tenant_vat_setting_revisions ----------------------------------------------
BEGIN;

SET LOCAL lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS tenant_vat_setting_revisions (
  id                  UUID         PRIMARY KEY,
  tenant_id           UUID         NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  vat_registered      BOOLEAN      NOT NULL,
  reason              TEXT         NOT NULL,
  created_by_user_id  UUID         NOT NULL,
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),
  -- Composite-FK target, so a provisioning request cannot name another tenant's revision.
  CONSTRAINT uq_tenant_vat_setting_revisions_id_tenant UNIQUE (id, tenant_id),
  CONSTRAINT tenant_vat_setting_revisions_reason_bounds CHECK (length(reason) BETWEEN 1 AND 200)
);

-- The read (latest revision) and the newest-first keyset page.
CREATE INDEX IF NOT EXISTS idx_tenant_vat_setting_revisions_tenant_latest
  ON tenant_vat_setting_revisions (tenant_id, created_at DESC, id DESC);

ALTER TABLE tenant_vat_setting_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_vat_setting_revisions FORCE  ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_vat_setting_revisions_tenant_read ON tenant_vat_setting_revisions;
DROP POLICY IF EXISTS tenant_vat_setting_revisions_tenant_insert ON tenant_vat_setting_revisions;
DROP POLICY IF EXISTS tenant_vat_setting_revisions_platform_read ON tenant_vat_setting_revisions;

CREATE POLICY tenant_vat_setting_revisions_tenant_read ON tenant_vat_setting_revisions
  FOR SELECT USING (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

CREATE POLICY tenant_vat_setting_revisions_tenant_insert ON tenant_vat_setting_revisions
  FOR INSERT WITH CHECK (tenant_id = CASE
      WHEN current_setting('app.current_tenant', true) = '' THEN NULL
      ELSE current_setting('app.current_tenant', true)::uuid END);

-- A platform admin (the provisioning service, which offers requests across tenants) reads the revision a request
-- names. It never writes one: only the tenant's owner does.
CREATE POLICY tenant_vat_setting_revisions_platform_read ON tenant_vat_setting_revisions
  FOR SELECT USING (current_setting('app.is_platform_admin', true) = 'true');

COMMIT;

-- 2. erp_provisioning_request: the VAT value, the new kind and its routing ------
BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE erp_provisioning_request ADD COLUMN IF NOT EXISTS vat_registered BOOLEAN;
ALTER TABLE erp_provisioning_request ADD COLUMN IF NOT EXISTS vat_revision_id UUID;

ALTER TABLE erp_provisioning_request DROP CONSTRAINT IF EXISTS fk_erp_provisioning_request_vat_revision;
ALTER TABLE erp_provisioning_request
  ADD CONSTRAINT fk_erp_provisioning_request_vat_revision
    FOREIGN KEY (vat_revision_id, tenant_id) REFERENCES tenant_vat_setting_revisions (id, tenant_id)
    ON DELETE RESTRICT
    NOT VALID;

ALTER TABLE erp_provisioning_request DROP CONSTRAINT IF EXISTS erp_provisioning_request_kind_valid;
ALTER TABLE erp_provisioning_request
  ADD CONSTRAINT erp_provisioning_request_kind_valid
    CHECK (kind IN ('tenant.provision', 'store.provision', 'credential.rotate', 'tenant.vat.apply'))
    NOT VALID;

ALTER TABLE erp_provisioning_request DROP CONSTRAINT IF EXISTS erp_provisioning_request_rotation_shape;
ALTER TABLE erp_provisioning_request
  ADD CONSTRAINT erp_provisioning_request_rotation_shape
    CHECK ((kind IN ('credential.rotate', 'tenant.vat.apply')) = (routed_host_label IS NOT NULL)
           AND (kind = 'credential.rotate') = (rotation_trigger IS NOT NULL)
           AND (kind NOT IN ('credential.rotate', 'tenant.vat.apply') OR connector_registration_id IS NOT NULL)
           AND (routed_host_label IS NULL
                OR (routed_host_label ~ '^[a-z0-9][a-z0-9-]*$' AND length(routed_host_label) <= 64))
           AND (rotation_trigger IS NULL OR rotation_trigger IN ('forced', 'scheduled')))
    NOT VALID;

ALTER TABLE erp_provisioning_request DROP CONSTRAINT IF EXISTS erp_provisioning_request_vat_shape;
ALTER TABLE erp_provisioning_request
  ADD CONSTRAINT erp_provisioning_request_vat_shape
    CHECK ((kind <> 'tenant.vat.apply' OR vat_registered IS NOT NULL)
           AND (kind IN ('tenant.provision', 'tenant.vat.apply') OR vat_registered IS NULL)
           AND (vat_revision_id IS NULL OR vat_registered IS NOT NULL))
    NOT VALID;

COMMIT;

-- Each VALIDATE in its own transaction (SHARE UPDATE EXCLUSIVE: reads and writes continue).
BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE erp_provisioning_request VALIDATE CONSTRAINT fk_erp_provisioning_request_vat_revision;
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE erp_provisioning_request VALIDATE CONSTRAINT erp_provisioning_request_kind_valid;
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE erp_provisioning_request VALIDATE CONSTRAINT erp_provisioning_request_rotation_shape;
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE erp_provisioning_request VALIDATE CONSTRAINT erp_provisioning_request_vat_shape;
COMMIT;
