-- 0163_pos_pricing_stream_state -- Jira RTV-20 slice B2 (successor of RT-1486), `[GATED: migration]`.
--
-- Storage for the POS pricing stream: spec 043 §10.3 (services/backend-core/specs/043-pos-offline-price-activation/
-- design.md) without `store_pricing_time_basis_epochs` (gated on RT-279), plus the interim `pricing.offline` setting
-- (§7.2, G4-8; spec 044 §14.5 B2). Contracts: pricing/pos-pricing.yaml and pricing/price-change-sets.yaml
-- 1.1.0-draft (RTV-20 B1). No runtime reads or writes any of this until RTV-20 B3. It activates nothing: no
-- `tenant_pricing_authority` row changes and every tenant stays on `legacy`.
--
--   pricing_offline_policy_revisions  The offline pricing settings of a tenant (`scope = 'tenant'`) or of one Store
--                                     (`scope = 'store'`, `set` or `clear`), one immutable row per change (the 0050
--                                     pattern). A `set` holds all five §7.2 values, inside the bounds the till
--                                     clamps to, so a stored value is the value in effect. No row = the system
--                                     defaults, a Backend-Core constant. Which level wins is decided at read.
--   pricing_device_revision_state     What one paired till last received, applied and failed to apply, its last clock
--                                     state and its last manifest read. One row per device, updated in place. Evidence
--                                     for Pricing Health and the cutover readiness check, never authority.
--   pricing_device_clock_incidents    Clock problems a till reported when it re-anchored (§4.2, §9.2). Append-only;
--                                     the primary key makes a resent incident a no-op.
--   change_sets.critical              The flag of an emergency set (§8.1, G4-9). §10.3 names only the revision's
--                                     column, but the B1 contract accepts and returns the flag on a draft set, so the
--                                     set must hold it until it is published. It changes only while the result is a
--                                     draft, so the flag an approver saw is the flag that is published.
--   pricing_revisions.critical        The flag of the published revision. A trigger copies it from the Change Set, so
--                                     the two never differ and a build that does not know the column is still right.
--
-- Isolation: ENABLE + FORCE RLS with tenant policies (the empty-GUC CASE of 0010 / 0121) on the three new tables:
-- SELECT and INSERT, and UPDATE only on pricing_device_revision_state. No DELETE policy. Composite FKs pin a device to
-- its own tenant and Store, and a recorded revision to one that reached that Store (pricing_revision_stores).
--
-- Grants: none here. docs/operations/sql/pos-pricing-stream-domain-grants.sql (the three tables) and
-- pricing-domain-grants.sql (change_sets.critical) grant the domain role in deploy/README.md step 2; the API refuses
-- to boot without them (DOMAIN_REQUIRED_GRANTS).
--
-- DATA-LIFECYCLE CLASSIFICATION (SI-012 / §XIV): BUSINESS-CLASS. Opaque ids, revision numbers, enumerations, seconds,
-- instants and one short free-text `reason` (documented "no PII"). No secret, money or customer reference.
--
-- Locks: ONE transaction, lock_timeout 2s. ACCESS EXCLUSIVE on change_sets and pricing_revisions (ADD COLUMN with a
-- constant default is catalog-only; each CHECK scans a small table once). The new FKs take SHARE ROW EXCLUSIVE on
-- tenants, stores, devices and pricing_revision_stores until COMMIT: their writes wait, reads continue. On a timeout
-- nothing is applied; retry.
--
-- Rollback: 0163_pos_pricing_stream_state.down.sql. It refuses while any of this holds data.

BEGIN;

SET LOCAL lock_timeout = '2s';

-- =============================================================================
-- 1. critical (change_sets, pricing_revisions)
-- =============================================================================

ALTER TABLE change_sets
  ADD COLUMN critical BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT change_sets_critical_emergency_only CHECK (NOT critical OR kind = 'emergency');

ALTER TABLE pricing_revisions
  ADD COLUMN critical BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT pricing_revisions_critical_emergency_only CHECK (NOT critical OR kind = 'emergency');

-- An edit returns a set to draft first (0123: with a new version), so a change of the flag on a set that stays
-- validated, pending, approved or published would skip validation and the second person's approval.
CREATE FUNCTION change_sets_critical_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.critical IS DISTINCT FROM OLD.critical AND NEW.state <> 'draft' THEN
    RAISE EXCEPTION 'change set %: critical changes only in a draft, not in %', OLD.id, NEW.state
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER change_sets_critical_guard BEFORE UPDATE ON change_sets
  FOR EACH ROW EXECUTE FUNCTION change_sets_critical_guard();

CREATE FUNCTION pricing_revisions_copy_critical() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.critical := COALESCE(
    (SELECT c.critical FROM public.change_sets c WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.change_set_id), false);
  RETURN NEW;
END
$$;

CREATE TRIGGER pricing_revisions_copy_critical BEFORE INSERT ON pricing_revisions
  FOR EACH ROW EXECUTE FUNCTION pricing_revisions_copy_critical();

-- =============================================================================
-- 2. pricing_offline_policy_revisions (the interim `pricing.offline` setting)
-- =============================================================================

CREATE TABLE pricing_offline_policy_revisions (
  id                      UUID         PRIMARY KEY,
  tenant_id               UUID         NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  scope                   TEXT         NOT NULL,
  -- The Store of a store-scope revision; NULL for the tenant level.
  store_id                UUID         NULL,
  kind                    TEXT         NOT NULL,
  -- The value (§7.2); all NULL for a `clear`.
  offline_mode            TEXT         NULL,
  max_staleness_seconds   INTEGER      NULL,
  warn_after_seconds      INTEGER      NULL,
  online_window_seconds   INTEGER      NULL,
  poll_interval_seconds   INTEGER      NULL,
  reason                  TEXT         NOT NULL,
  -- The scope's previous latest revision (the publish's expectedRevisionId).
  supersedes_revision_id  UUID         NULL,
  created_by_user_id      UUID         NOT NULL,
  created_at              TIMESTAMPTZ  NOT NULL DEFAULT now(),
  correlation_id          UUID         NOT NULL,
  CONSTRAINT pricing_offline_policy_revisions_id_tenant_uk UNIQUE (id, tenant_id),
  CONSTRAINT pricing_offline_policy_revisions_store_fk FOREIGN KEY (tenant_id, store_id)
    REFERENCES stores (tenant_id, id) ON DELETE RESTRICT,
  -- A predecessor of the same tenant (same scope and Store: the chain guard).
  CONSTRAINT pricing_offline_policy_revisions_supersedes_fk FOREIGN KEY (supersedes_revision_id, tenant_id)
    REFERENCES pricing_offline_policy_revisions (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT pricing_offline_policy_revisions_scope CHECK (scope IN ('tenant', 'store')),
  CONSTRAINT pricing_offline_policy_revisions_kind CHECK (kind IN ('set', 'clear')),
  CONSTRAINT pricing_offline_policy_revisions_store_iff_scope CHECK ((scope = 'store') = (store_id IS NOT NULL)),
  -- Only a Store has a level to fall back to (0050); a tenant goes back to the defaults by setting them.
  CONSTRAINT pricing_offline_policy_revisions_clear_is_store CHECK (kind = 'set' OR scope = 'store'),
  -- A `clear` has no value; a `set` has all five.
  CONSTRAINT pricing_offline_policy_revisions_value_whole CHECK (
    num_nonnulls(offline_mode, max_staleness_seconds, warn_after_seconds, online_window_seconds, poll_interval_seconds)
      = CASE kind WHEN 'set' THEN 5 ELSE 0 END),
  CONSTRAINT pricing_offline_policy_revisions_mode
    CHECK (offline_mode IS NULL OR offline_mode IN ('allow_cached', 'deny_if_stale', 'online_only')),
  -- The bounds the till clamps to (§7.2). 259200 s = 72 h, the ceiling of the configured stale threshold.
  CONSTRAINT pricing_offline_policy_revisions_max_staleness
    CHECK (max_staleness_seconds IS NULL OR max_staleness_seconds BETWEEN 1 AND 259200),
  CONSTRAINT pricing_offline_policy_revisions_warn_after CHECK (warn_after_seconds IS NULL OR warn_after_seconds >= 1),
  CONSTRAINT pricing_offline_policy_revisions_poll_interval
    CHECK (poll_interval_seconds IS NULL OR poll_interval_seconds BETWEEN 60 AND 3600),
  CONSTRAINT pricing_offline_policy_revisions_online_window
    CHECK (online_window_seconds IS NULL OR online_window_seconds >= poll_interval_seconds + 60),
  CONSTRAINT pricing_offline_policy_revisions_reason_length CHECK (char_length(reason) BETWEEN 1 AND 200),
  CONSTRAINT pricing_offline_policy_revisions_not_self
    CHECK (supersedes_revision_id IS NULL OR supersedes_revision_id <> id)
);

-- One linear chain per scope: one first revision, and each is superseded at most once.
CREATE UNIQUE INDEX uq_pricing_offline_policy_revisions_tenant_first
  ON pricing_offline_policy_revisions (tenant_id) WHERE scope = 'tenant' AND supersedes_revision_id IS NULL;
CREATE UNIQUE INDEX uq_pricing_offline_policy_revisions_store_first
  ON pricing_offline_policy_revisions (tenant_id, store_id) WHERE scope = 'store' AND supersedes_revision_id IS NULL;
CREATE UNIQUE INDEX uq_pricing_offline_policy_revisions_supersedes
  ON pricing_offline_policy_revisions (supersedes_revision_id) WHERE supersedes_revision_id IS NOT NULL;
-- The latest revision of a scope, and its history newest first.
CREATE INDEX ix_pricing_offline_policy_revisions_scope_latest
  ON pricing_offline_policy_revisions (tenant_id, scope, store_id, created_at DESC, id DESC);

-- The 0050 chain guard: the predecessor exists (23503), is of the same scope and Store, and is not newer (23514: a
-- publish whose transaction began before its predecessor's would otherwise reverse the newest-first order).
CREATE FUNCTION pricing_offline_policy_revisions_before_insert() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
DECLARE
  p public.pricing_offline_policy_revisions%ROWTYPE;
BEGIN
  NEW.created_at := now();
  IF NEW.supersedes_revision_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT * INTO p FROM public.pricing_offline_policy_revisions r
   WHERE r.id = NEW.supersedes_revision_id AND r.tenant_id = NEW.tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'offline pricing policy revision % supersedes an unknown revision', NEW.id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF p.scope <> NEW.scope OR p.store_id IS DISTINCT FROM NEW.store_id THEN
    RAISE EXCEPTION 'offline pricing policy revision % supersedes a revision of another scope', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.created_at < p.created_at THEN
    RAISE EXCEPTION 'offline pricing policy revision % is dated before the revision it supersedes', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER pricing_offline_policy_revisions_before_insert BEFORE INSERT ON pricing_offline_policy_revisions
  FOR EACH ROW EXECUTE FUNCTION pricing_offline_policy_revisions_before_insert();
CREATE TRIGGER pricing_offline_policy_revisions_append_only_row BEFORE UPDATE OR DELETE ON pricing_offline_policy_revisions
  FOR EACH ROW EXECUTE FUNCTION pricing_append_only();
CREATE TRIGGER pricing_offline_policy_revisions_append_only_truncate BEFORE TRUNCATE ON pricing_offline_policy_revisions
  FOR EACH STATEMENT EXECUTE FUNCTION pricing_append_only();

-- =============================================================================
-- 3. pricing_device_revision_state
-- =============================================================================

CREATE TABLE pricing_device_revision_state (
  tenant_id               UUID         NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  store_id                UUID         NOT NULL,
  device_id               UUID         NOT NULL,
  last_received_revision  BIGINT       NULL,
  last_received_epoch     INTEGER      NULL,
  last_received_at        TIMESTAMPTZ  NULL,
  last_applied_revision   BIGINT       NULL,
  last_applied_epoch      INTEGER      NULL,
  -- The till's trusted lower time bound when it promoted the projection (device time, evidence only).
  device_applied_at       TIMESTAMPTZ  NULL,
  -- Server time of the ack.
  last_applied_ack_at     TIMESTAMPTZ  NULL,
  last_failed_revision    BIGINT       NULL,
  last_failed_epoch       INTEGER      NULL,
  last_failure_code       TEXT         NULL,
  last_failed_at          TIMESTAMPTZ  NULL,
  last_clock_state        TEXT         NULL,
  -- Server time of this device's latest manifest read (200 or 304).
  last_check_at           TIMESTAMPTZ  NULL,
  CONSTRAINT pricing_device_revision_state_pk PRIMARY KEY (tenant_id, device_id),
  CONSTRAINT pricing_device_revision_state_device_fk FOREIGN KEY (device_id, tenant_id, store_id)
    REFERENCES devices (id, tenant_id, store_id) ON DELETE RESTRICT,
  -- Only a revision that reached this Store can be recorded.
  CONSTRAINT pricing_device_revision_state_received_fk FOREIGN KEY (tenant_id, store_id, last_received_revision)
    REFERENCES pricing_revision_stores (tenant_id, store_id, revision_no) ON DELETE RESTRICT,
  CONSTRAINT pricing_device_revision_state_applied_fk FOREIGN KEY (tenant_id, store_id, last_applied_revision)
    REFERENCES pricing_revision_stores (tenant_id, store_id, revision_no) ON DELETE RESTRICT,
  CONSTRAINT pricing_device_revision_state_failed_fk FOREIGN KEY (tenant_id, store_id, last_failed_revision)
    REFERENCES pricing_revision_stores (tenant_id, store_id, revision_no) ON DELETE RESTRICT,
  CONSTRAINT pricing_device_revision_state_received_whole CHECK (
    num_nonnulls(last_received_revision, last_received_epoch, last_received_at) IN (0, 3)),
  CONSTRAINT pricing_device_revision_state_applied_whole CHECK (
    num_nonnulls(last_applied_revision, last_applied_epoch, device_applied_at, last_applied_ack_at) IN (0, 4)),
  CONSTRAINT pricing_device_revision_state_failed_whole CHECK (
    num_nonnulls(last_failed_revision, last_failed_epoch, last_failure_code, last_failed_at) IN (0, 4)),
  CONSTRAINT pricing_device_revision_state_epochs CHECK (
    COALESCE(last_received_epoch, 0) >= 0 AND COALESCE(last_applied_epoch, 0) >= 0 AND COALESCE(last_failed_epoch, 0) >= 0),
  CONSTRAINT pricing_device_revision_state_failure_code CHECK (last_failure_code IS NULL OR last_failure_code IN (
    'transport', 'page_inconsistent', 'malformed', 'invalid_segment', 'hash_mismatch', 'downgrade', 'storage')),
  CONSTRAINT pricing_device_revision_state_clock_state
    CHECK (last_clock_state IS NULL OR last_clock_state IN ('anchored', 'unverified', 'suspect'))
);

-- Pricing Health and the readiness check read the tills of one Store.
CREATE INDEX ix_pricing_device_revision_state_store ON pricing_device_revision_state (tenant_id, store_id);

-- A late ack of an older pair is accepted by the contract but never moves the recorded state back. The runtime skips
-- it; this refuses a write that would.
CREATE FUNCTION pricing_device_revision_state_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.device_id <> OLD.device_id OR NEW.store_id <> OLD.store_id THEN
    RAISE EXCEPTION 'pricing device state %: its tenant, Store and device never change', OLD.device_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF (OLD.last_received_revision IS NOT NULL AND (NEW.last_received_revision IS NULL
        OR (NEW.last_received_revision, NEW.last_received_epoch) < (OLD.last_received_revision, OLD.last_received_epoch)))
     OR (OLD.last_applied_revision IS NOT NULL AND (NEW.last_applied_revision IS NULL
        OR (NEW.last_applied_revision, NEW.last_applied_epoch) < (OLD.last_applied_revision, OLD.last_applied_epoch)))
     OR (OLD.last_failed_revision IS NOT NULL AND (NEW.last_failed_revision IS NULL
        OR (NEW.last_failed_revision, NEW.last_failed_epoch) < (OLD.last_failed_revision, OLD.last_failed_epoch))) THEN
    RAISE EXCEPTION 'pricing device state %: a recorded pair never moves back', OLD.device_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER pricing_device_revision_state_guard BEFORE UPDATE ON pricing_device_revision_state
  FOR EACH ROW EXECUTE FUNCTION pricing_device_revision_state_guard();

-- =============================================================================
-- 4. pricing_device_clock_incidents
-- =============================================================================

CREATE TABLE pricing_device_clock_incidents (
  tenant_id          UUID         NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  -- The device's Store: with it, the FK pins the device to its own tenant.
  store_id           UUID         NOT NULL,
  device_id          UUID         NOT NULL,
  kind               TEXT         NOT NULL,
  -- The till's episode number, the one its sale lines carry in `pricingCapture`.
  untrusted_episode  BIGINT       NOT NULL,
  by_ms              BIGINT       NOT NULL,
  trusted_floor      TIMESTAMPTZ  NOT NULL,
  -- The contract's `from` (device time, possibly forged).
  from_at            TIMESTAMPTZ  NOT NULL,
  anchored_at        TIMESTAMPTZ  NOT NULL,
  reported_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
  -- One incident per device, kind and episode: the first report wins (ON CONFLICT DO NOTHING).
  CONSTRAINT pricing_device_clock_incidents_pk PRIMARY KEY (device_id, kind, untrusted_episode),
  CONSTRAINT pricing_device_clock_incidents_device_fk FOREIGN KEY (device_id, tenant_id, store_id)
    REFERENCES devices (id, tenant_id, store_id) ON DELETE RESTRICT,
  CONSTRAINT pricing_device_clock_incidents_kind CHECK (kind IN ('ran_ahead', 'rolled_back')),
  CONSTRAINT pricing_device_clock_incidents_episode CHECK (untrusted_episode >= 1),
  CONSTRAINT pricing_device_clock_incidents_by_ms CHECK (by_ms >= 0)
);

CREATE TRIGGER pricing_device_clock_incidents_append_only_row BEFORE UPDATE OR DELETE ON pricing_device_clock_incidents
  FOR EACH ROW EXECUTE FUNCTION pricing_append_only();
CREATE TRIGGER pricing_device_clock_incidents_append_only_truncate BEFORE TRUNCATE ON pricing_device_clock_incidents
  FOR EACH STATEMENT EXECUTE FUNCTION pricing_append_only();

-- =============================================================================
-- 5. Row-level security
-- =============================================================================

DO $$
DECLARE
  -- The empty-GUC CASE guard: '' reads as NULL, never a cast error.
  tenant_match CONSTANT text := 'tenant_id = CASE'
    || ' WHEN current_setting(''app.current_tenant'', true) = '''' THEN NULL'
    || ' ELSE current_setting(''app.current_tenant'', true)::uuid END';
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'pricing_offline_policy_revisions', 'pricing_device_revision_state', 'pricing_device_clock_incidents'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (%s)', t || '_tenant_select', t, tenant_match);
    EXECUTE format('CREATE POLICY %I ON %I FOR INSERT WITH CHECK (%s)', t || '_tenant_insert', t, tenant_match);
  END LOOP;
  EXECUTE format('CREATE POLICY pricing_device_revision_state_tenant_update ON pricing_device_revision_state'
    || ' FOR UPDATE USING (%s) WITH CHECK (%s)', tenant_match, tenant_match);
END
$$;

COMMIT;
