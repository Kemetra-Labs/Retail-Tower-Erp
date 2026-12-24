-- 0172_support_access_emergency.sql
--
-- Emergency entry and its notices (RTV-58). [GATED] migration: additive and reversible.
-- Contract: packages/contracts/openapi/support-access.openapi.yaml.
--
-- Changes, in order:
--   1. support_access_grants admits the kind `emergency`: active at once for one
--      hour, with no request window and no decision, and with the contact attempts
--      staff made. New columns hold the staff report and the owner's review.
--   2. Its guard function is replaced. New, the rest is unchanged:
--        - the database sets an emergency's times; they never move;
--        - the report (platform context) and the review (tenant context, an active
--          owner) are each set once, after the access is over, also on an ended row.
--   3. support_access_notices: one row per person to tell about a request, an
--      emergency entry or a suspension. A platform context inserts it unsent; the
--      tenant's own context records attempts, sending (or `skipped`: no longer needed,
--      or nobody left to send it to) and seeing, forward only.
--      Rows are never deleted.
--
-- Isolation: RLS ENABLED + FORCED on the new table, as on support_access_grants.
--
-- DATA-LIFECYCLE CLASSIFICATION (SI-012 / XIV)
-- SECURITY / ACCESS-RECORD class. contact_attempts and staff_report are free text
-- written by staff for the shop (the contract forbids customer data in them).
-- support_access_notices holds identifiers, timestamps and enum values; never an
-- email address. No sweep deletes any of it.
--
-- Lock impact (one transaction): users and tenants get SHARE ROW EXCLUSIVE for the
-- new foreign keys, and support_access_grants (a small table) ACCESS EXCLUSIVE,
-- under lock_timeout = 2s. On a timeout nothing is applied; retry.
-- Grants: none here. docs/operations/sql/support-access-domain-grants.sql is run
-- again by hand. The API and the worker boot without it.
--
-- Deploy order: apply this before the runtime that starts emergency entries, and do
-- not serve an older one beside it: that one does not end an emergency grant when a
-- tenant is suspended.
--
-- Rollback: 0172_support_access_emergency.down.sql DISCARDS every emergency entry
-- and every notice.

BEGIN;

SET LOCAL lock_timeout = '2s';

LOCK TABLE users, tenants IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE support_access_grants
  DROP CONSTRAINT support_access_grants_kind_check,
  DROP CONSTRAINT support_access_grants_request_window_check,
  DROP CONSTRAINT support_access_grants_period_check,
  DROP CONSTRAINT support_access_grants_state_check,
  ALTER COLUMN request_expires_at DROP NOT NULL,
  ADD COLUMN contact_attempts jsonb,
  ADD COLUMN staff_report text,
  ADD COLUMN reported_at timestamptz,
  ADD COLUMN reviewed_at timestamptz,
  ADD COLUMN reviewed_by_user_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  ADD CONSTRAINT support_access_grants_kind_check CHECK (kind IN ('view', 'repair', 'emergency')),
  ADD CONSTRAINT support_access_grants_request_window_check
    CHECK (CASE WHEN kind = 'emergency' THEN request_expires_at IS NULL
                ELSE request_expires_at IS NOT NULL AND request_expires_at > requested_at
                     AND request_expires_at <= requested_at + interval '24 hours'
                     AND (kind = 'repair' OR request_expires_at = requested_at + interval '24 hours') END),
  ADD CONSTRAINT support_access_grants_period_check
    CHECK ((starts_at IS NULL) = (expires_at IS NULL)
           AND (starts_at IS NULL
                OR CASE WHEN kind = 'emergency'
                     THEN starts_at = requested_at AND expires_at = starts_at + interval '1 hour'
                     ELSE decided_at IS NOT NULL AND starts_at = decided_at
                          AND expires_at > starts_at AND expires_at <= starts_at + interval '24 hours' END)),
  ADD CONSTRAINT support_access_grants_state_check
    CHECK (CASE
      WHEN kind = 'emergency' THEN starts_at IS NOT NULL AND decided_at IS NULL
        AND (end_reason IS NULL OR end_reason IN ('stopped_by_owner', 'ended_by_staff', 'tenant_suspended'))
      WHEN end_reason IS NULL THEN (decided_at IS NULL) = (starts_at IS NULL)
      WHEN end_reason = 'withdrawn' THEN decided_at IS NULL
      WHEN end_reason = 'declined' THEN decided_at IS NOT NULL AND starts_at IS NULL
      WHEN end_reason IN ('stopped_by_owner', 'ended_by_staff')
        THEN (decided_at IS NULL) = (starts_at IS NULL) AND (starts_at IS NOT NULL OR kind = 'repair')
      WHEN end_reason = 'tenant_suspended' THEN (decided_at IS NULL) = (starts_at IS NULL)
      ELSE false
    END),
  ADD CONSTRAINT support_access_grants_contact_attempts_check
    CHECK ((kind = 'emergency') = (contact_attempts IS NOT NULL)
           AND CASE WHEN contact_attempts IS NULL THEN true
                    WHEN jsonb_typeof(contact_attempts) <> 'array' THEN false
                    ELSE jsonb_array_length(contact_attempts) BETWEEN 2 AND 10
                         AND jsonb_array_length(contact_attempts) = jsonb_array_length(jsonb_path_query_array(contact_attempts,
                           'strict $[*] ? (@.type() == "object" && @.at.type() == "string" && @.note.type() == "string")')) END),
  ADD CONSTRAINT support_access_grants_report_check
    CHECK ((staff_report IS NULL) = (reported_at IS NULL)
           AND (staff_report IS NULL
                OR (kind = 'emergency' AND staff_report = btrim(staff_report)
                    AND char_length(staff_report) BETWEEN 10 AND 2000))),
  ADD CONSTRAINT support_access_grants_review_check
    CHECK ((reviewed_at IS NULL) = (reviewed_by_user_id IS NULL)
           AND (reviewed_at IS NULL OR (kind = 'emergency' AND reviewed_by_user_id <> staff_user_id)));

CREATE OR REPLACE FUNCTION support_access_grants_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  is_platform boolean := COALESCE(current_setting('app.is_platform_admin', true), '') = 'true';
  open_until timestamptz;
  parent support_access_grants%ROWTYPE;
  ends_with_parent boolean;
  review_columns constant text[] := ARRAY['staff_report', 'reported_at', 'reviewed_at', 'reviewed_by_user_id'];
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
       OR NEW.expires_at IS NOT NULL OR NEW.ended_at IS NOT NULL OR NEW.end_reason IS NOT NULL
       OR NEW.staff_report IS NOT NULL OR NEW.reported_at IS NOT NULL OR NEW.reviewed_at IS NOT NULL
       OR NEW.reviewed_by_user_id IS NOT NULL THEN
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
    ELSIF NEW.kind = 'emergency' THEN
      -- Active at once, for one hour, without a decision.
      NEW.request_expires_at := NULL;
      NEW.starts_at := NEW.requested_at;
      NEW.expires_at := NEW.requested_at + interval '1 hour';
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

  -- The report and the review of an emergency entry: each set once, alone, after
  -- the access is over, also on an ended row.
  IF (NEW.staff_report, NEW.reported_at, NEW.reviewed_at, NEW.reviewed_by_user_id)
     IS DISTINCT FROM (OLD.staff_report, OLD.reported_at, OLD.reviewed_at, OLD.reviewed_by_user_id) THEN
    IF OLD.kind <> 'emergency' OR (OLD.ended_at IS NULL AND OLD.expires_at > clock_timestamp())
       OR to_jsonb(NEW) - review_columns IS DISTINCT FROM to_jsonb(OLD) - review_columns THEN
      RAISE EXCEPTION 'support_access_grants: only an emergency entry that is over is reported or reviewed, and nothing else changes'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (NEW.staff_report, NEW.reported_at) IS DISTINCT FROM (OLD.staff_report, OLD.reported_at) THEN
      IF NOT is_platform OR OLD.reported_at IS NOT NULL OR NEW.staff_report IS NULL THEN
        RAISE EXCEPTION 'support_access_grants: staff report once'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      NEW.reported_at := clock_timestamp();
    END IF;
    IF (NEW.reviewed_at, NEW.reviewed_by_user_id) IS DISTINCT FROM (OLD.reviewed_at, OLD.reviewed_by_user_id) THEN
      IF is_platform OR OLD.reviewed_at IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM memberships m JOIN roles r ON r.id = m.role_id
         WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.reviewed_by_user_id
           AND m.revoked_at IS NULL AND m.deleted_at IS NULL AND r.code = 'owner'
      ) THEN
        RAISE EXCEPTION 'support_access_grants: only an active owner of the tenant closes a review, once'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      NEW.reviewed_at := clock_timestamp();
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'support_access_grants row % has ended and is frozen', OLD.id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.staff_user_id, NEW.kind, NEW.reason, NEW.ticket_ref, NEW.requested_at,
      NEW.request_expires_at, NEW.repair_group, NEW.parent_grant_id, NEW.contact_attempts)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.staff_user_id, OLD.kind, OLD.reason, OLD.ticket_ref, OLD.requested_at,
      OLD.request_expires_at, OLD.repair_group, OLD.parent_grant_id, OLD.contact_attempts) THEN
    RAISE EXCEPTION 'support_access_grants: the request itself is frozen'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF (NEW.decided_at, NEW.decided_by_user_id, NEW.starts_at, NEW.expires_at)
     IS DISTINCT FROM (OLD.decided_at, OLD.decided_by_user_id, OLD.starts_at, OLD.expires_at) THEN
    IF OLD.kind = 'emergency' THEN
      RAISE EXCEPTION 'support_access_grants: an emergency entry has no decision, and its hour never moves'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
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

CREATE TABLE support_access_notices (
  id                uuid PRIMARY KEY,
  tenant_id         uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  subject_type      text NOT NULL
    CONSTRAINT support_access_notices_subject_type_check CHECK (subject_type IN ('request', 'emergency', 'suspension')),
  subject_id        uuid NOT NULL,
  grant_id          uuid REFERENCES support_access_grants (id) ON DELETE RESTRICT,
  recipient_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  recipient_kind    text NOT NULL
    CONSTRAINT support_access_notices_recipient_kind_check CHECK (recipient_kind IN ('member', 'fallback')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  state             text NOT NULL DEFAULT 'pending'
    CONSTRAINT support_access_notices_state_check CHECK (state IN ('pending', 'sent', 'skipped')),
  attempts          integer NOT NULL DEFAULT 0,
  last_attempt_at   timestamptz,
  sent_at           timestamptz,
  seen_at           timestamptz,
  CONSTRAINT support_access_notices_one_each UNIQUE (subject_id, recipient_user_id),
  CONSTRAINT support_access_notices_subject_check
    CHECK (CASE WHEN subject_type = 'suspension' THEN grant_id IS NULL
                ELSE grant_id IS NOT NULL AND grant_id = subject_id END),
  CONSTRAINT support_access_notices_progress_check
    CHECK (attempts >= 0 AND (attempts = 0) = (last_attempt_at IS NULL)
           AND (state = 'sent') = (sent_at IS NOT NULL) AND (state <> 'sent' OR attempts > 0)),
  CONSTRAINT support_access_notices_seen_check
    CHECK (seen_at IS NULL OR (recipient_kind = 'member' AND subject_type <> 'request'))
);

-- The sweep's work, and one person's unseen notices.
CREATE INDEX support_access_notices_unsent_idx
  ON support_access_notices (tenant_id, created_at) WHERE state <> 'sent';
CREATE INDEX support_access_notices_sent_idx
  ON support_access_notices (tenant_id, sent_at) WHERE state = 'sent';
CREATE INDEX support_access_notices_unseen_idx
  ON support_access_notices (tenant_id, recipient_user_id, created_at)
  WHERE seen_at IS NULL AND recipient_kind = 'member' AND subject_type <> 'request';
CREATE INDEX support_access_notices_grant_idx ON support_access_notices (grant_id);

CREATE FUNCTION support_access_notices_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  is_platform boolean := COALESCE(current_setting('app.is_platform_admin', true), '') = 'true';
  progress_columns constant text[] := ARRAY['state', 'attempts', 'last_attempt_at', 'sent_at', 'seen_at'];
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'support_access_notices rows are never deleted: % is not permitted', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT is_platform OR NEW.state <> 'pending' OR NEW.attempts <> 0 OR NEW.seen_at IS NOT NULL THEN
      RAISE EXCEPTION 'support_access_notices: a notice is inserted unsent, by a platform context'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.grant_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM support_access_grants g
       WHERE g.id = NEW.grant_id AND g.tenant_id = NEW.tenant_id
         AND (g.kind = 'emergency') = (NEW.subject_type = 'emergency')
    ) THEN
      RAISE EXCEPTION 'support_access_notices: the grant does not match the notice'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.created_at := clock_timestamp();
    RETURN NEW;
  END IF;

  IF is_platform OR to_jsonb(NEW) - progress_columns IS DISTINCT FROM to_jsonb(OLD) - progress_columns THEN
    RAISE EXCEPTION 'support_access_notices: a notice is frozen; only its tenant context records progress'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.state, NEW.attempts, NEW.last_attempt_at, NEW.sent_at)
     IS DISTINCT FROM (OLD.state, OLD.attempts, OLD.last_attempt_at, OLD.sent_at) THEN
    IF OLD.state <> 'pending' OR NEW.attempts NOT IN (OLD.attempts, OLD.attempts + 1) THEN
      RAISE EXCEPTION 'support_access_notices: sending only moves forward'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.last_attempt_at := CASE WHEN NEW.attempts > OLD.attempts THEN clock_timestamp() ELSE OLD.last_attempt_at END;
    NEW.sent_at := CASE WHEN NEW.state = 'sent' THEN clock_timestamp() END;
  END IF;
  IF NEW.seen_at IS DISTINCT FROM OLD.seen_at THEN
    IF OLD.seen_at IS NOT NULL THEN
      RAISE EXCEPTION 'support_access_notices: a notice is seen once'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.seen_at := clock_timestamp();
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER support_access_notices_guard_row
  BEFORE INSERT OR UPDATE OR DELETE ON support_access_notices
  FOR EACH ROW EXECUTE FUNCTION support_access_notices_guard();

CREATE TRIGGER support_access_notices_guard_truncate
  BEFORE TRUNCATE ON support_access_notices
  FOR EACH STATEMENT EXECUTE FUNCTION support_access_notices_guard();

ALTER TABLE support_access_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_access_notices FORCE ROW LEVEL SECURITY;

CREATE POLICY support_access_notices_platform_admin ON support_access_notices
  USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');

CREATE POLICY support_access_notices_tenant_select ON support_access_notices
  FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

CREATE POLICY support_access_notices_tenant_update ON support_access_notices
  FOR UPDATE
  USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

COMMIT;
