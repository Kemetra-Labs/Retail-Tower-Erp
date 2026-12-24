-- 0182_support_owner_recoveries.sql
--
-- Restoring a lost owner (RTV-58). [GATED] migration: additive and reversible.
-- Contract: packages/contracts/openapi/owner-recovery.openapi.yaml.
--
-- One row is one attempt by platform staff to give a tenant a new owner, after the
-- old one lost access and proved who they are. Everyone concerned is told first and
-- can stop it during a wait. The API works without this table.
--
-- Changes, in order:
--   1. support_owner_recoveries. Its states:
--        waiting    neither completed, accepted nor ended
--        completed  the invitation was sent (completed_at), not accepted yet
--        accepted   the new owner joined
--        ended      ended_at and end_reason set
--      The proof is recorded as seen, never copied: a call back to the number on
--      file and at least one official document, or two documents when there is no
--      number on file.
--   2. A guard trigger: a row is inserted by a platform context, for an active tenant
--      and for an active owner of it who is not a staff account; it is completed no
--      sooner than its wait after everyone was told, with an owner invitation to the
--      address given at the start; it is accepted with that invitation only, and ended
--      once, each by the right side; times are the server's; the new owner's address is
--      cleared when it closes; an accepted or ended row is frozen, and no row is ever deleted.
--   3. support_access_notices: three subjects for a recovery (`recovery_id`), one
--      notice per person and subject, and `first_attempt_at`, which retries never move.
--   4. support_owner_invitations: the `lost_owner` kind.
--
-- Isolation: RLS ENABLED + FORCED. The platform-admin setting reads, inserts and
-- updates; a tenant context reads its own rows and may only cancel.
--
-- DATA-LIFECYCLE CLASSIFICATION (SI-012 / XIV)
-- SECURITY / ACCESS-RECORD class: identifiers, timestamps, enum values, a
-- pattern-bound ticket reference, a free-text reason written by staff, and one email
-- address until the row closes. Rows are never deleted; no sweep is added.
--
-- Lock impact (one transaction): SHARE ROW EXCLUSIVE on users, tenants and
-- invitations for the new foreign keys, ACCESS EXCLUSIVE on support_access_notices
-- and support_owner_invitations; taken first under lock_timeout = 2s. The two changed
-- tables are small and their new CHECKs and unique index are validated in place. On a
-- timeout nothing is applied; retry.
-- Grants: none here. docs/operations/sql/support-access-domain-grants.sql is run
-- by hand once per approved environment. The API boots without it.
--
-- Rollback: 0182_support_owner_recoveries.down.sql.

BEGIN;

SET LOCAL lock_timeout = '2s';

LOCK TABLE users, tenants, invitations IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE support_access_notices, support_owner_invitations IN ACCESS EXCLUSIVE MODE;

CREATE TABLE support_owner_recoveries (
  id                    uuid PRIMARY KEY,
  tenant_id             uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  lost_owner_user_id    uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  new_owner_email       citext
    CONSTRAINT support_owner_recoveries_email_check
    CHECK (new_owner_email IS NULL OR (new_owner_email::text ~ '^[^@[:space:]]+@[^@[:space:]]+$' AND char_length(new_owner_email::text) <= 254)),
  reason                text NOT NULL
    CONSTRAINT support_owner_recoveries_reason_check
    CHECK (reason = btrim(reason) AND char_length(reason) BETWEEN 10 AND 500),
  ticket_ref            text
    CONSTRAINT support_owner_recoveries_ticket_ref_check
    CHECK (ticket_ref IS NULL OR ticket_ref ~ '^[A-Za-z0-9][A-Za-z0-9._:#/-]{0,63}$'),
  proof_number_on_file  boolean NOT NULL,
  proof_called_back     boolean NOT NULL,
  proof_documents       text[] NOT NULL,
  -- The owners told at the start: a sign-in by any of them stops it, whatever their role is later.
  told_owner_ids        uuid[] NOT NULL,
  wait_hours            integer NOT NULL
    CONSTRAINT support_owner_recoveries_wait_check CHECK (wait_hours BETWEEN 24 AND 720),
  started_by_user_id    uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  started_at            timestamptz NOT NULL DEFAULT now(),
  completed_by_user_id  uuid REFERENCES users (id) ON DELETE RESTRICT,
  completed_at          timestamptz,
  invitation_id         uuid REFERENCES invitations (id) ON DELETE RESTRICT,
  accepted_at           timestamptz,
  ended_at              timestamptz,
  ended_by_user_id      uuid REFERENCES users (id) ON DELETE RESTRICT,
  end_reason            text,
  CONSTRAINT support_owner_recoveries_proof_check
    CHECK (cardinality(proof_documents) BETWEEN 1 AND 5
           AND proof_documents <@ ARRAY['commercial_register', 'tax_card', 'national_id', 'lease', 'other_official']
           AND array_position(proof_documents, NULL) IS NULL
           AND CASE WHEN proof_number_on_file THEN proof_called_back
                    ELSE NOT proof_called_back AND cardinality(proof_documents) >= 2 END),
  CONSTRAINT support_owner_recoveries_told_check
    CHECK (array_position(told_owner_ids, NULL) IS NULL AND lost_owner_user_id = ANY (told_owner_ids)),
  CONSTRAINT support_owner_recoveries_completed_check
    CHECK ((completed_at IS NULL) = (completed_by_user_id IS NULL) AND (completed_at IS NULL) = (invitation_id IS NULL)
           AND (accepted_at IS NULL OR completed_at IS NOT NULL)),
  CONSTRAINT support_owner_recoveries_closed_check
    CHECK ((accepted_at IS NULL OR ended_at IS NULL)
           AND (new_owner_email IS NULL) = (accepted_at IS NOT NULL OR ended_at IS NOT NULL)),
  CONSTRAINT support_owner_recoveries_ended_check
    CHECK ((ended_at IS NULL) = (end_reason IS NULL)
           AND CASE WHEN end_reason IS NULL THEN ended_by_user_id IS NULL
                    WHEN end_reason IN ('cancelled_by_shop', 'cancelled_by_staff') THEN ended_by_user_id IS NOT NULL
                    ELSE end_reason IN ('owner_signed_in', 'members_changed', 'tenant_suspended', 'lapsed')
                         AND ended_by_user_id IS NULL END)
);

-- One open recovery per tenant.
CREATE UNIQUE INDEX support_owner_recoveries_one_open
  ON support_owner_recoveries (tenant_id) WHERE ended_at IS NULL AND accepted_at IS NULL;
CREATE INDEX support_owner_recoveries_tenant_idx
  ON support_owner_recoveries (tenant_id, started_at DESC, id DESC);

CREATE FUNCTION support_owner_recoveries_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  is_platform boolean := COALESCE(current_setting('app.is_platform_admin', true), '') = 'true';
  progress_columns constant text[] := ARRAY['new_owner_email', 'completed_by_user_id', 'completed_at',
    'invitation_id', 'accepted_at', 'ended_at', 'ended_by_user_id', 'end_reason'];
  told_at timestamptz;
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'support_owner_recoveries rows are never deleted: % is not permitted', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT is_platform OR NEW.completed_at IS NOT NULL OR NEW.accepted_at IS NOT NULL OR NEW.ended_at IS NOT NULL THEN
      RAISE EXCEPTION 'support_owner_recoveries: a recovery is started waiting, by a platform context'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.started_by_user_id AND u.is_platform_admin AND u.deleted_at IS NULL) THEN
      RAISE EXCEPTION 'support_owner_recoveries: only a staff account starts a recovery'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (SELECT count(DISTINCT d) <> count(*) FROM unnest(NEW.proof_documents) d) THEN
      RAISE EXCEPTION 'support_owner_recoveries: each document is named once'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM tenants t WHERE t.id = NEW.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'support_owner_recoveries: the tenant is not active'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM memberships m JOIN roles r ON r.id = m.role_id JOIN users u ON u.id = m.user_id
       WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.lost_owner_user_id AND m.revoked_at IS NULL
         AND m.deleted_at IS NULL AND r.code = 'owner' AND u.deleted_at IS NULL AND NOT u.is_platform_admin
    ) THEN
      RAISE EXCEPTION 'support_owner_recoveries: the lost owner is not an active owner of this tenant'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.started_at := clock_timestamp();
    RETURN NEW;
  END IF;

  IF OLD.ended_at IS NOT NULL OR OLD.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'support_owner_recoveries row % is closed and frozen', OLD.id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF to_jsonb(NEW) - progress_columns IS DISTINCT FROM to_jsonb(OLD) - progress_columns
     OR (NEW.new_owner_email IS NOT NULL AND NEW.new_owner_email IS DISTINCT FROM OLD.new_owner_email) THEN
    RAISE EXCEPTION 'support_owner_recoveries: what was started is frozen'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT is_platform AND (NEW.end_reason IS DISTINCT FROM 'cancelled_by_shop'
     OR (NEW.completed_at, NEW.completed_by_user_id, NEW.invitation_id, NEW.accepted_at)
        IS DISTINCT FROM (OLD.completed_at, OLD.completed_by_user_id, OLD.invitation_id, OLD.accepted_at)) THEN
    RAISE EXCEPTION 'support_owner_recoveries: the shop may only cancel'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NEW.end_reason IS NOT NULL THEN
    IF (NEW.completed_at, NEW.completed_by_user_id, NEW.invitation_id, NEW.accepted_at)
       IS DISTINCT FROM (OLD.completed_at, OLD.completed_by_user_id, OLD.invitation_id, OLD.accepted_at) THEN
      RAISE EXCEPTION 'support_owner_recoveries: ending changes nothing else'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.end_reason = 'cancelled_by_shop' AND (is_platform OR NOT EXISTS (
      SELECT 1 FROM memberships m JOIN roles r ON r.id = m.role_id JOIN users u ON u.id = m.user_id
       WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.ended_by_user_id AND m.revoked_at IS NULL
         AND m.deleted_at IS NULL AND r.code IN ('owner', 'tenant_admin') AND NOT u.is_platform_admin
    )) THEN
      RAISE EXCEPTION 'support_owner_recoveries: only an active owner or tenant admin, never staff, cancels for the shop'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.end_reason = 'cancelled_by_staff'
       AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.ended_by_user_id AND u.is_platform_admin) THEN
      RAISE EXCEPTION 'support_owner_recoveries: only a staff account cancels for staff'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.ended_at := GREATEST(clock_timestamp(), OLD.started_at);
    NEW.new_owner_email := NULL;
    RETURN NEW;
  END IF;
  IF NEW.ended_at IS NOT NULL OR NEW.ended_by_user_id IS NOT NULL THEN
    RAISE EXCEPTION 'support_owner_recoveries: an ended recovery has a reason'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Completed once; sending again changes only the invitation.
  IF OLD.completed_at IS NOT NULL
     AND (NEW.completed_at, NEW.completed_by_user_id) IS DISTINCT FROM (OLD.completed_at, OLD.completed_by_user_id) THEN
    RAISE EXCEPTION 'support_owner_recoveries: a recovery is completed once'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.invitation_id IS DISTINCT FROM OLD.invitation_id THEN
    -- A fresh, usable owner invitation to exactly the address given at the start.
    IF NOT EXISTS (
      SELECT 1 FROM support_owner_invitations s
        JOIN invitations i ON i.id = s.invitation_id
        JOIN roles r ON r.id = i.role_id
       WHERE s.invitation_id = NEW.invitation_id AND s.tenant_id = OLD.tenant_id AND s.kind = 'lost_owner'
         AND i.tenant_id = OLD.tenant_id AND i.email = OLD.new_owner_email AND r.code = 'owner'
         AND i.store_access_kind = 'all' AND i.status = 'pending' AND i.expires_at > clock_timestamp()
         AND i.deleted_at IS NULL AND s.created_at >= OLD.started_at
    ) THEN
      RAISE EXCEPTION 'support_owner_recoveries: the invitation does not belong to this recovery'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM tenants t WHERE t.id = OLD.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'support_owner_recoveries: the tenant is not active'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.completed_at IS NULL THEN
      told_at := support_owner_recovery_told_at(OLD.id);
      -- The runtime may wait longer than wait_hours, never less.
      IF told_at IS NULL OR clock_timestamp() < told_at + make_interval(hours => OLD.wait_hours) THEN
        RAISE EXCEPTION 'support_owner_recoveries: the wait is not over'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM users u WHERE u.id = NEW.completed_by_user_id AND u.is_platform_admin AND u.deleted_at IS NULL
      ) THEN
        RAISE EXCEPTION 'support_owner_recoveries: only a staff account completes a recovery'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      NEW.completed_at := clock_timestamp();
    END IF;
  END IF;
  IF NEW.accepted_at IS NOT NULL THEN
    IF OLD.completed_at IS NULL OR NEW.invitation_id IS DISTINCT FROM OLD.invitation_id OR NOT EXISTS (
      SELECT 1 FROM invitations i WHERE i.id = OLD.invitation_id AND i.status = 'accepted'
    ) THEN
      RAISE EXCEPTION 'support_owner_recoveries: its invitation was not accepted'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.accepted_at := GREATEST(clock_timestamp(), OLD.completed_at);
    NEW.new_owner_email := NULL;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER support_owner_recoveries_guard_row
  BEFORE INSERT OR UPDATE OR DELETE ON support_owner_recoveries
  FOR EACH ROW EXECUTE FUNCTION support_owner_recoveries_guard();

CREATE TRIGGER support_owner_recoveries_guard_truncate
  BEFORE TRUNCATE ON support_owner_recoveries
  FOR EACH STATEMENT EXECUTE FUNCTION support_owner_recoveries_guard();

ALTER TABLE support_owner_recoveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_owner_recoveries FORCE ROW LEVEL SECURITY;

CREATE POLICY support_owner_recoveries_platform_admin ON support_owner_recoveries
  USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');

CREATE POLICY support_owner_recoveries_tenant_select ON support_owner_recoveries
  FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

CREATE POLICY support_owner_recoveries_tenant_update ON support_owner_recoveries
  FOR UPDATE
  USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

ALTER TABLE support_owner_invitations
  DROP CONSTRAINT support_owner_invitations_kind_check,
  ADD CONSTRAINT support_owner_invitations_kind_check CHECK (kind IN ('first_owner', 'lost_owner'));

ALTER TABLE support_access_notices
  DROP CONSTRAINT support_access_notices_subject_type_check,
  DROP CONSTRAINT support_access_notices_one_each,
  DROP CONSTRAINT support_access_notices_subject_check,
  ADD COLUMN recovery_id uuid REFERENCES support_owner_recoveries (id) ON DELETE RESTRICT,
  ADD COLUMN first_attempt_at timestamptz,
  ADD CONSTRAINT support_access_notices_subject_type_check
    CHECK (subject_type IN ('request', 'emergency', 'suspension',
                            'recovery_started', 'recovery_completed', 'recovery_accepted')),
  ADD CONSTRAINT support_access_notices_one_each UNIQUE (subject_id, subject_type, recipient_user_id),
  ADD CONSTRAINT support_access_notices_subject_check
    CHECK (CASE WHEN subject_type = 'suspension' THEN grant_id IS NULL AND recovery_id IS NULL
                WHEN subject_type IN ('request', 'emergency')
                  THEN recovery_id IS NULL AND grant_id IS NOT NULL AND grant_id = subject_id
                ELSE grant_id IS NULL AND recovery_id IS NOT NULL AND recovery_id = subject_id END);

CREATE INDEX support_access_notices_recovery_idx
  ON support_access_notices (recovery_id) WHERE recovery_id IS NOT NULL;

-- When the last person was told that a recovery started, or NULL while somebody's email
-- was not tried yet, while the mail service has taken none of them, or when an owner who
-- had to be told has no notice. An email it has not taken counts from 6 hours after its
-- first attempt, so one dead address cannot hold the wait up and its retry never moves it.
-- Nothing counts from before the first email that was taken, so a mail outage does. The wait counts from here, for the runtime and the guard.
CREATE FUNCTION support_owner_recovery_told_at(recovery uuid) RETURNS timestamptz
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT CASE WHEN min(n.sent_at) IS NULL
                OR bool_or(n.state = 'pending' AND n.first_attempt_at IS NULL)
                OR NOT (SELECT o.told_owner_ids FROM support_owner_recoveries o WHERE o.id = recovery)
                       <@ array_agg(n.recipient_user_id) THEN NULL
              ELSE GREATEST(min(n.sent_at), max(LEAST(n.sent_at, n.first_attempt_at + interval '6 hours')) FILTER (WHERE n.state <> 'skipped')) END
    FROM support_access_notices n
   WHERE n.recovery_id = recovery AND n.subject_type = 'recovery_started'
$$;

CREATE OR REPLACE FUNCTION support_access_notices_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  is_platform boolean := COALESCE(current_setting('app.is_platform_admin', true), '') = 'true';
  progress_columns constant text[] := ARRAY['state', 'attempts', 'first_attempt_at', 'last_attempt_at', 'sent_at', 'seen_at'];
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
    IF NEW.recovery_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM support_owner_recoveries o
       WHERE o.id = NEW.recovery_id AND o.tenant_id = NEW.tenant_id AND o.ended_at IS NULL
         AND CASE NEW.subject_type WHEN 'recovery_started' THEN o.completed_at IS NULL
                                   WHEN 'recovery_completed' THEN o.completed_at IS NOT NULL
                                   ELSE o.accepted_at IS NOT NULL END
    ) THEN
      RAISE EXCEPTION 'support_access_notices: the recovery does not match the notice'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.created_at := clock_timestamp();
    NEW.first_attempt_at := NULL;
    RETURN NEW;
  END IF;

  IF is_platform OR to_jsonb(NEW) - progress_columns IS DISTINCT FROM to_jsonb(OLD) - progress_columns THEN
    RAISE EXCEPTION 'support_access_notices: a notice is frozen; only its tenant context records progress'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Set below on the first attempt, and never moved by a later one.
  NEW.first_attempt_at := OLD.first_attempt_at;
  IF (NEW.state, NEW.attempts, NEW.last_attempt_at, NEW.sent_at)
     IS DISTINCT FROM (OLD.state, OLD.attempts, OLD.last_attempt_at, OLD.sent_at) THEN
    IF OLD.state <> 'pending' OR NEW.attempts NOT IN (OLD.attempts, OLD.attempts + 1) THEN
      RAISE EXCEPTION 'support_access_notices: sending only moves forward'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.last_attempt_at := CASE WHEN NEW.attempts > OLD.attempts THEN clock_timestamp() ELSE OLD.last_attempt_at END;
    IF NEW.attempts > OLD.attempts THEN
      NEW.first_attempt_at := COALESCE(OLD.first_attempt_at, NEW.last_attempt_at);
    END IF;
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

COMMIT;
