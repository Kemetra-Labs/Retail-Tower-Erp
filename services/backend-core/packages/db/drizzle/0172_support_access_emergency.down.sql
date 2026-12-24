-- 0172_support_access_emergency.down.sql
--
-- Rollback for 0172_support_access_emergency.sql (RTV-58): drops the notices and
-- restores the CHECKs and the guard function of 0171.
--
-- DATA LOSS: every emergency entry, its report and review, and every notice are
-- LOST. View and repair grants and all audit_events rows are kept. Stop every
-- runtime that reads them first.
--
-- The guard refuses deletes, so the grants table's triggers are off for that one
-- statement, inside this transaction.
--
-- Lock impact: ACCESS EXCLUSIVE on support_access_grants, and on users and tenants
-- for the dropped foreign keys, taken first under lock_timeout = 2s. On a timeout
-- nothing changes; retry.

BEGIN;

SET LOCAL lock_timeout = '2s';
-- FORCE RLS applies to the table's owner too.
SET LOCAL app.is_platform_admin = 'true';

LOCK TABLE users, tenants IN ACCESS EXCLUSIVE MODE;

DROP TABLE IF EXISTS support_access_notices;
DROP FUNCTION IF EXISTS support_access_notices_guard();

ALTER TABLE support_access_grants DISABLE TRIGGER USER;
DELETE FROM support_access_grants WHERE kind = 'emergency';
ALTER TABLE support_access_grants ENABLE TRIGGER USER;

ALTER TABLE support_access_grants
  DROP CONSTRAINT IF EXISTS support_access_grants_kind_check,
  DROP CONSTRAINT IF EXISTS support_access_grants_request_window_check,
  DROP CONSTRAINT IF EXISTS support_access_grants_period_check,
  DROP CONSTRAINT IF EXISTS support_access_grants_state_check,
  DROP CONSTRAINT IF EXISTS support_access_grants_contact_attempts_check,
  DROP CONSTRAINT IF EXISTS support_access_grants_report_check,
  DROP CONSTRAINT IF EXISTS support_access_grants_review_check,
  DROP COLUMN IF EXISTS contact_attempts,
  DROP COLUMN IF EXISTS staff_report,
  DROP COLUMN IF EXISTS reported_at,
  DROP COLUMN IF EXISTS reviewed_at,
  DROP COLUMN IF EXISTS reviewed_by_user_id,
  ALTER COLUMN request_expires_at SET NOT NULL,
  ADD CONSTRAINT support_access_grants_kind_check CHECK (kind IN ('view', 'repair')),
  ADD CONSTRAINT support_access_grants_request_window_check
    CHECK (request_expires_at > requested_at AND request_expires_at <= requested_at + interval '24 hours'
           AND (kind = 'repair' OR request_expires_at = requested_at + interval '24 hours')),
  ADD CONSTRAINT support_access_grants_period_check
    CHECK ((starts_at IS NULL) = (expires_at IS NULL)
           AND (starts_at IS NULL
                OR (decided_at IS NOT NULL AND starts_at = decided_at
                    AND expires_at > starts_at AND expires_at <= starts_at + interval '24 hours'))),
  ADD CONSTRAINT support_access_grants_state_check
    CHECK (CASE
      WHEN end_reason IS NULL THEN (decided_at IS NULL) = (starts_at IS NULL)
      WHEN end_reason = 'withdrawn' THEN decided_at IS NULL
      WHEN end_reason = 'declined' THEN decided_at IS NOT NULL AND starts_at IS NULL
      WHEN end_reason IN ('stopped_by_owner', 'ended_by_staff')
        THEN (decided_at IS NULL) = (starts_at IS NULL) AND (starts_at IS NOT NULL OR kind = 'repair')
      WHEN end_reason = 'tenant_suspended' THEN (decided_at IS NULL) = (starts_at IS NULL)
      ELSE false
    END);

CREATE OR REPLACE FUNCTION support_access_grants_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  is_platform boolean := COALESCE(current_setting('app.is_platform_admin', true), '') = 'true';
  open_until timestamptz;
  parent support_access_grants%ROWTYPE;
  ends_with_parent boolean;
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
    IF NEW.kind = 'repair' THEN
      SELECT * INTO parent FROM support_access_grants p WHERE p.id = NEW.parent_grant_id FOR SHARE;
      IF NOT FOUND OR parent.kind <> 'view' OR parent.tenant_id <> NEW.tenant_id
         OR parent.staff_user_id <> NEW.staff_user_id OR parent.ended_at IS NOT NULL
         OR parent.expires_at IS NULL OR parent.expires_at <= NEW.requested_at THEN
        RAISE EXCEPTION 'support_access_grants: a repair needs this staff member''s active view grant for the tenant'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      -- The request cannot outlive the view it depends on.
      NEW.request_expires_at := LEAST(NEW.request_expires_at, parent.expires_at);
    END IF;
    IF EXISTS (
      SELECT 1 FROM support_access_grants g
       WHERE g.tenant_id = NEW.tenant_id AND g.staff_user_id = NEW.staff_user_id AND g.ended_at IS NULL
         AND g.kind = NEW.kind AND g.repair_group IS NOT DISTINCT FROM NEW.repair_group
         AND COALESCE(g.expires_at, g.request_expires_at) > NEW.requested_at
    ) THEN
      RAISE EXCEPTION 'support_access_grants: this staff member already has an open grant of this kind for this tenant'
        USING ERRCODE = 'unique_violation', CONSTRAINT = 'support_access_grants_one_open';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'support_access_grants row % has ended and is frozen', OLD.id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.staff_user_id, NEW.kind, NEW.reason, NEW.ticket_ref, NEW.requested_at,
      NEW.request_expires_at, NEW.repair_group, NEW.parent_grant_id)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.staff_user_id, OLD.kind, OLD.reason, OLD.ticket_ref, OLD.requested_at,
      OLD.request_expires_at, OLD.repair_group, OLD.parent_grant_id) THEN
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
      IF NEW.kind = 'repair' THEN
        -- A stop of the view waits for this approval, or this approval sees the stop.
        SELECT * INTO parent FROM support_access_grants p WHERE p.id = NEW.parent_grant_id FOR SHARE;
        IF NOT FOUND OR parent.ended_at IS NOT NULL OR parent.expires_at <= NEW.decided_at THEN
          RAISE EXCEPTION 'support_access_grants: the view grant this repair depends on is not active'
            USING ERRCODE = 'insufficient_privilege';
        END IF;
        NEW.expires_at := LEAST(NEW.expires_at, parent.expires_at);
      END IF;
    END IF;
  END IF;

  IF NEW.end_reason IS NOT NULL THEN
    IF is_platform <> (NEW.end_reason IN ('withdrawn', 'ended_by_staff', 'tenant_suspended')) THEN
      RAISE EXCEPTION 'support_access_grants: this side may not end a grant as %', NEW.end_reason
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    ends_with_parent := OLD.kind = 'repair' AND EXISTS (
      SELECT 1 FROM support_access_grants p WHERE p.id = OLD.parent_grant_id AND p.end_reason = NEW.end_reason
    );
    IF NEW.end_reason IN ('stopped_by_owner', 'ended_by_staff') AND OLD.starts_at IS NULL AND NOT ends_with_parent THEN
      RAISE EXCEPTION 'support_access_grants: a waiting request ends as % only with the view it depends on', NEW.end_reason
        USING ERRCODE = 'check_violation';
    END IF;
    open_until := COALESCE(OLD.expires_at, OLD.request_expires_at);
    IF NEW.end_reason <> 'tenant_suspended' AND NOT ends_with_parent AND open_until <= clock_timestamp() THEN
      RAISE EXCEPTION 'support_access_grants: the grant has already lapsed or expired'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- Never before the decision, so a server clock stepping back cannot block a stop.
    NEW.ended_at := GREATEST(clock_timestamp(), NEW.decided_at, NEW.requested_at);
  END IF;

  RETURN NEW;
END
$$;

COMMIT;
