-- 0181_support_owner_invitations.down.sql
--
-- Rollback for 0181_support_owner_invitations.sql (RTV-58). Drops the table (its
-- triggers, policy and index go with it), then its guard function. Nothing older
-- was altered.
--
-- A pending first-owner invitation would then be accepted under the ordinary
-- rules, so every pending one is revoked first. An older API does the same: before
-- rolling the API back, revoke INSERT on this table and cancel what is pending.
--
-- DATA LOSS: which invitations were first-owner invitations is LOST; the
-- invitations and their audit_events rows are kept. Then roll back the
-- runtime that reads the table, and run this last.
--
-- Lock impact: ACCESS EXCLUSIVE on the dropped table and on the tables its foreign
-- keys reference (users, tenants, invitations), taken first; lock_timeout bounds
-- each wait at 2s. On a timeout nothing changes; retry.

BEGIN;

SET LOCAL lock_timeout = '2s';
-- The migration owner is subject to FORCE RLS.
SELECT set_config('app.is_platform_admin', 'true', true),
       set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);

LOCK TABLE users, tenants, invitations IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF to_regclass('public.support_owner_invitations') IS NOT NULL THEN
    UPDATE invitations i SET status = 'revoked', updated_at = now()
      FROM support_owner_invitations s
     WHERE s.invitation_id = i.id AND i.status = 'pending';
  END IF;
END
$$;

DROP TABLE IF EXISTS support_owner_invitations;
DROP FUNCTION IF EXISTS support_owner_invitations_guard();

COMMIT;
