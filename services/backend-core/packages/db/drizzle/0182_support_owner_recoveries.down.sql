-- 0182_support_owner_recoveries.down.sql
--
-- Rollback for 0182_support_owner_recoveries.sql (RTV-58): drops the recoveries and
-- restores the notices' CHECKs, unique rule and guard function of 0172 and the kind
-- of 0181.
--
-- A pending lost-owner invitation would then be accepted under the ordinary rules,
-- so every pending one is revoked first.
--
-- DATA LOSS: every owner recovery, its notices, and which invitations were
-- lost-owner invitations are LOST. The invitations, all other notices and all
-- audit_events rows are kept. Stop every runtime that reads them first.
--
-- The guards refuse deletes, so those tables' triggers are off for the delete, inside
-- this transaction.
--
-- Lock impact: ACCESS EXCLUSIVE on users, tenants, invitations and the changed
-- tables, taken first under lock_timeout = 2s. On a timeout nothing changes; retry.

BEGIN;

SET LOCAL lock_timeout = '2s';
-- FORCE RLS applies to the table's owner too.
SELECT set_config('app.is_platform_admin', 'true', true),
       set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);

LOCK TABLE users, tenants, invitations IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF to_regclass('public.support_owner_recoveries') IS NOT NULL THEN
    LOCK TABLE support_owner_recoveries IN ACCESS EXCLUSIVE MODE;
  END IF;
END
$$;
LOCK TABLE support_access_notices, support_owner_invitations IN ACCESS EXCLUSIVE MODE;

UPDATE invitations i SET status = 'revoked', updated_at = now()
  FROM support_owner_invitations s
 WHERE s.invitation_id = i.id AND s.kind = 'lost_owner' AND i.status = 'pending';

ALTER TABLE support_access_notices DISABLE TRIGGER USER;
DELETE FROM support_access_notices WHERE subject_type IN ('recovery_started', 'recovery_completed', 'recovery_accepted');
ALTER TABLE support_access_notices ENABLE TRIGGER USER;

ALTER TABLE support_owner_invitations DISABLE TRIGGER USER;
DELETE FROM support_owner_invitations WHERE kind = 'lost_owner';
ALTER TABLE support_owner_invitations ENABLE TRIGGER USER;

DROP FUNCTION IF EXISTS support_owner_recovery_told_at(uuid);
DROP INDEX IF EXISTS support_access_notices_recovery_idx;

ALTER TABLE support_access_notices
  DROP CONSTRAINT IF EXISTS support_access_notices_subject_type_check,
  DROP CONSTRAINT IF EXISTS support_access_notices_one_each,
  DROP CONSTRAINT IF EXISTS support_access_notices_subject_check,
  DROP COLUMN IF EXISTS recovery_id,
  DROP COLUMN IF EXISTS first_attempt_at,
  ADD CONSTRAINT support_access_notices_subject_type_check CHECK (subject_type IN ('request', 'emergency', 'suspension')),
  ADD CONSTRAINT support_access_notices_one_each UNIQUE (subject_id, recipient_user_id),
  ADD CONSTRAINT support_access_notices_subject_check
    CHECK (CASE WHEN subject_type = 'suspension' THEN grant_id IS NULL
                ELSE grant_id IS NOT NULL AND grant_id = subject_id END);

ALTER TABLE support_owner_invitations
  DROP CONSTRAINT IF EXISTS support_owner_invitations_kind_check,
  ADD CONSTRAINT support_owner_invitations_kind_check CHECK (kind IN ('first_owner'));

DROP TABLE IF EXISTS support_owner_recoveries;
DROP FUNCTION IF EXISTS support_owner_recoveries_guard();

CREATE OR REPLACE FUNCTION support_access_notices_guard() RETURNS trigger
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

COMMIT;
