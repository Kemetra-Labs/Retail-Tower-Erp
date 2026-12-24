-- 0170_support_access_grants.sql
--
-- Support access grants (RTV-58). [GATED] migration: additive and reversible.
-- Contract: packages/contracts/openapi/support-access.openapi.yaml.
--
-- One row is one staff member's request for access to one tenant, and what the
-- tenant's owner decided. Only the `view` kind exists; later migrations add
-- the others. The API works without this table: its operations answer 503.
--
-- Changes, in order:
--   1. support_access_grants. The CHECKs allow exactly the contract's states:
--        requested / lapsed  nothing decided, not ended
--        active / expired    decided, started, not ended
--        ended               ended_at and end_reason set
--      `lapsed` and `expired` are computed from the clock, never stored.
--   2. A guard trigger, so a code bug cannot widen access:
--        - rows are never deleted or truncated, and an ended row is frozen;
--        - a row is inserted undecided, by a platform context, with server times,
--          for an active tenant, and only when the staff member has no open grant
--          for it (an advisory lock serialises requests and decisions);
--        - identity, kind and reason are frozen; a decision is made once, before
--          the request lapses, by an active owner of the tenant who is not the
--          staff member; an approval lasts at most 24 hours and never moves;
--        - a tenant context may only decide or stop; a platform context may only
--          withdraw, end or close with `tenant_suspended`; a lapsed or expired
--          grant is closed only that way.
--      The runtime authorises the actor, and closes grants when a tenant is
--      suspended and again before it is reactivated.
--
-- Isolation: RLS ENABLED + FORCED. A tenant context reads and updates its own
-- rows; the platform-admin setting reads, inserts and updates.
--
-- DATA-LIFECYCLE CLASSIFICATION (SI-012 / XIV)
-- SECURITY / ACCESS-RECORD class: identifiers, timestamps, enum values, a
-- pattern-bound ticket reference and a free-text reason written by staff for the
-- shop's owner (10 to 500 characters; the contract forbids customer data in it).
-- Rows are never deleted; no sweep is added.
--
-- Lock impact (one transaction): only a new table is created. tenants and users
-- get SHARE ROW EXCLUSIVE for the new foreign keys, taken first under
-- lock_timeout = 2s (the 0062 precedent): their writes wait until COMMIT, reads
-- continue. On a timeout nothing is applied; retry.
-- Grants: none here. docs/operations/sql/support-access-domain-grants.sql is run
-- by hand once per approved environment. The API boots without it.
--
-- Rollback: 0170_support_access_grants.down.sql drops the table and DISCARDS
-- every row (audit_events rows stay).

BEGIN;

SET LOCAL lock_timeout = '2s';

LOCK TABLE users, tenants IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE support_access_grants (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  staff_user_id      uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  kind               text NOT NULL
    CONSTRAINT support_access_grants_kind_check CHECK (kind IN ('view')),
  reason             text NOT NULL
    CONSTRAINT support_access_grants_reason_check
    CHECK (reason = btrim(reason) AND char_length(reason) BETWEEN 10 AND 500),
  ticket_ref         text
    CONSTRAINT support_access_grants_ticket_ref_check
    CHECK (ticket_ref IS NULL OR ticket_ref ~ '^[A-Za-z0-9][A-Za-z0-9._:#/-]{0,63}$'),
  requested_at       timestamptz NOT NULL DEFAULT now(),
  request_expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  decided_at         timestamptz,
  decided_by_user_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  starts_at          timestamptz,
  expires_at         timestamptz,
  ended_at           timestamptz,
  end_reason         text,
  CONSTRAINT support_access_grants_request_window_check
    CHECK (request_expires_at = requested_at + interval '24 hours'),
  CONSTRAINT support_access_grants_decided_check
    CHECK ((decided_at IS NULL) = (decided_by_user_id IS NULL)
           AND (decided_at IS NULL OR (decided_at >= requested_at AND decided_at < request_expires_at))
           AND decided_by_user_id IS DISTINCT FROM staff_user_id),
  CONSTRAINT support_access_grants_period_check
    CHECK ((starts_at IS NULL) = (expires_at IS NULL)
           AND (starts_at IS NULL
                OR (decided_at IS NOT NULL AND starts_at = decided_at
                    AND expires_at > starts_at AND expires_at <= starts_at + interval '24 hours'))),
  CONSTRAINT support_access_grants_ended_check
    CHECK ((ended_at IS NULL) = (end_reason IS NULL)
           AND (ended_at IS NULL OR ended_at >= COALESCE(decided_at, requested_at))),
  CONSTRAINT support_access_grants_state_check
    CHECK (CASE
      WHEN end_reason IS NULL THEN (decided_at IS NULL) = (starts_at IS NULL)
      WHEN end_reason = 'withdrawn' THEN decided_at IS NULL
      WHEN end_reason = 'declined' THEN decided_at IS NOT NULL AND starts_at IS NULL
      WHEN end_reason IN ('stopped_by_owner', 'ended_by_staff') THEN starts_at IS NOT NULL
      WHEN end_reason = 'tenant_suspended' THEN (decided_at IS NULL) = (starts_at IS NULL)
      ELSE false
    END)
);

-- The open grants of one staff member in one tenant: the insert guard, and later the access check.
CREATE INDEX support_access_grants_open_idx
  ON support_access_grants (tenant_id, staff_user_id)
  WHERE ended_at IS NULL;
-- Newest first, for the shop's list and for the staff member's own list.
CREATE INDEX support_access_grants_tenant_idx
  ON support_access_grants (tenant_id, requested_at DESC, id DESC);
CREATE INDEX support_access_grants_staff_idx
  ON support_access_grants (staff_user_id, requested_at DESC, id DESC);

CREATE FUNCTION support_access_grants_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  is_platform boolean := COALESCE(current_setting('app.is_platform_admin', true), '') = 'true';
  open_until timestamptz;
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'support_access_grants rows are never deleted: % is not permitted', TG_OP
      USING ERRCODE = 'insufficient_privilege',
            HINT = 'End the grant (ended_at, end_reason); its row is kept.';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT is_platform THEN
      RAISE EXCEPTION 'support_access_grants: only a platform context requests access'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.decided_at IS NOT NULL OR NEW.decided_by_user_id IS NOT NULL OR NEW.starts_at IS NOT NULL
       OR NEW.expires_at IS NOT NULL OR NEW.ended_at IS NOT NULL OR NEW.end_reason IS NOT NULL THEN
      RAISE EXCEPTION 'support_access_grants: a request is inserted undecided'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'support_access_grants: request access in a READ COMMITTED transaction'
        USING ERRCODE = 'invalid_transaction_state',
              HINT = 'An older snapshot would miss a grant committed while this one waited.';
    END IF;
    PERFORM pg_advisory_xact_lock(
      hashtextextended('support_access_grants:' || NEW.tenant_id || ':' || NEW.staff_user_id, 0));
    IF NOT EXISTS (
      SELECT 1 FROM tenants t WHERE t.id = NEW.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'support_access_grants: the tenant is not active'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- Server times, taken after the lock.
    NEW.requested_at := clock_timestamp();
    NEW.request_expires_at := NEW.requested_at + interval '24 hours';
    IF EXISTS (
      SELECT 1 FROM support_access_grants g
       WHERE g.tenant_id = NEW.tenant_id AND g.staff_user_id = NEW.staff_user_id AND g.ended_at IS NULL
         AND COALESCE(g.expires_at, g.request_expires_at) > NEW.requested_at
    ) THEN
      RAISE EXCEPTION 'support_access_grants: this staff member already has an open grant for this tenant'
        USING ERRCODE = 'unique_violation', CONSTRAINT = 'support_access_grants_one_open';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'support_access_grants row % has ended and is frozen', OLD.id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.staff_user_id, NEW.kind, NEW.reason, NEW.ticket_ref, NEW.requested_at,
      NEW.request_expires_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.staff_user_id, OLD.kind, OLD.reason, OLD.ticket_ref, OLD.requested_at,
      OLD.request_expires_at) THEN
    RAISE EXCEPTION 'support_access_grants: the request itself is frozen'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF (NEW.decided_at, NEW.decided_by_user_id, NEW.starts_at, NEW.expires_at)
     IS DISTINCT FROM (OLD.decided_at, OLD.decided_by_user_id, OLD.starts_at, OLD.expires_at) THEN
    IF is_platform THEN
      RAISE EXCEPTION 'support_access_grants: only the shop decides'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.decided_at IS NOT NULL THEN
      RAISE EXCEPTION 'support_access_grants: a decision is made once'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- The insert guard's lock: a request arriving as this one lapses sees this decision.
    PERFORM pg_advisory_xact_lock(
      hashtextextended('support_access_grants:' || OLD.tenant_id || ':' || OLD.staff_user_id, 0));
    IF OLD.request_expires_at <= clock_timestamp() THEN
      RAISE EXCEPTION 'support_access_grants: the request has lapsed'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM memberships m JOIN roles r ON r.id = m.role_id
       WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.decided_by_user_id
         AND m.revoked_at IS NULL AND m.deleted_at IS NULL AND r.code = 'owner'
    ) THEN
      RAISE EXCEPTION 'support_access_grants: only an active owner of the tenant decides'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.starts_at IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM tenants t WHERE t.id = NEW.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'support_access_grants: the tenant is not active'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- Server times: the caller chooses only how long. Counted in seconds, so a
    -- clock change in the session's time zone cannot stretch or shorten a day.
    NEW.decided_at := clock_timestamp();
    IF NEW.starts_at IS NOT NULL THEN
      NEW.expires_at := NEW.decided_at
        + make_interval(secs => extract(epoch FROM NEW.expires_at - NEW.starts_at)::float8);
      NEW.starts_at := NEW.decided_at;
    END IF;
  END IF;

  IF NEW.end_reason IS NOT NULL THEN
    IF is_platform <> (NEW.end_reason IN ('withdrawn', 'ended_by_staff', 'tenant_suspended')) THEN
      RAISE EXCEPTION 'support_access_grants: this side may not end a grant as %', NEW.end_reason
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    open_until := COALESCE(OLD.expires_at, OLD.request_expires_at);
    IF NEW.end_reason <> 'tenant_suspended' AND open_until <= clock_timestamp() THEN
      RAISE EXCEPTION 'support_access_grants: the grant has already lapsed or expired'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- Never before the decision, so a server clock stepping back cannot block a stop.
    NEW.ended_at := GREATEST(clock_timestamp(), NEW.decided_at, NEW.requested_at);
  END IF;

  RETURN NEW;
END
$$;

CREATE TRIGGER support_access_grants_guard_row
  BEFORE INSERT OR UPDATE OR DELETE ON support_access_grants
  FOR EACH ROW EXECUTE FUNCTION support_access_grants_guard();

CREATE TRIGGER support_access_grants_guard_truncate
  BEFORE TRUNCATE ON support_access_grants
  FOR EACH STATEMENT EXECUTE FUNCTION support_access_grants_guard();

ALTER TABLE support_access_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_access_grants FORCE ROW LEVEL SECURITY;

CREATE POLICY support_access_grants_platform_admin ON support_access_grants
  USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');

CREATE POLICY support_access_grants_tenant_select ON support_access_grants
  FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

CREATE POLICY support_access_grants_tenant_update ON support_access_grants
  FOR UPDATE
  USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

COMMIT;
