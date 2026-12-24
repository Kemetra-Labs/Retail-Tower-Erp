-- 0174_support_owner_invitations.sql
--
-- First-owner invitations (RTV-58). [GATED] migration: additive and reversible.
-- Contract: packages/contracts/openapi/first-owner-invitation.openapi.yaml.
--
-- One row marks one `invitations` row as sent by platform staff to a tenant's
-- first owner, so accepting it can apply stricter rules than an ordinary
-- invitation. The address, the token and the state stay on `invitations`. A side
-- table and not a new column: the running API reads whole `invitations` rows, and
-- would fail on a database without the column.
--
-- Changes, in order:
--   1. support_owner_invitations. Only the `first_owner` kind exists.
--   2. A guard trigger: rows are inserted by a platform context only, for an
--      invitation of the same tenant, with the server's time; they are never
--      changed, deleted or truncated.
--
-- Isolation: RLS ENABLED + FORCED, for the platform-admin setting only. A tenant
-- context sees no row.
--
-- DATA-LIFECYCLE CLASSIFICATION (SI-012 / XIV)
-- SECURITY / ACCESS-RECORD class: identifiers, an enum value and a timestamp.
-- Rows are never deleted; no sweep is added.
--
-- Lock impact (one transaction): only a new table is created. tenants, users and
-- invitations get SHARE ROW EXCLUSIVE for the new foreign keys, taken first under
-- lock_timeout = 2s: their writes wait until COMMIT, reads continue. On a timeout
-- nothing is applied; retry.
-- Grants: none here. docs/operations/sql/support-access-domain-grants.sql is run
-- by hand once per approved environment. The API boots without it.
--
-- Rollback: 0174_support_owner_invitations.down.sql drops the table and DISCARDS
-- every row.

BEGIN;

SET LOCAL lock_timeout = '2s';

LOCK TABLE users, tenants, invitations IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE support_owner_invitations (
  invitation_id      uuid PRIMARY KEY REFERENCES invitations (id) ON DELETE RESTRICT,
  tenant_id          uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  kind               text NOT NULL
    CONSTRAINT support_owner_invitations_kind_check CHECK (kind IN ('first_owner')),
  created_by_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at         timestamptz NOT NULL DEFAULT now()
);

-- The newest invitation of a tenant.
CREATE INDEX support_owner_invitations_tenant_idx
  ON support_owner_invitations (tenant_id, created_at DESC, invitation_id DESC);

CREATE FUNCTION support_owner_invitations_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'support_owner_invitations rows are never changed: % is not permitted', TG_OP
      USING ERRCODE = 'insufficient_privilege',
            HINT = 'Revoke the invitation itself; this row is kept.';
  END IF;
  IF COALESCE(current_setting('app.is_platform_admin', true), '') <> 'true' THEN
    RAISE EXCEPTION 'support_owner_invitations: only a platform context invites a first owner'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM invitations i WHERE i.id = NEW.invitation_id AND i.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'support_owner_invitations: the invitation belongs to another tenant or does not exist'
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END
$$;

CREATE TRIGGER support_owner_invitations_guard_row
  BEFORE INSERT OR UPDATE OR DELETE ON support_owner_invitations
  FOR EACH ROW EXECUTE FUNCTION support_owner_invitations_guard();

CREATE TRIGGER support_owner_invitations_guard_truncate
  BEFORE TRUNCATE ON support_owner_invitations
  FOR EACH STATEMENT EXECUTE FUNCTION support_owner_invitations_guard();

ALTER TABLE support_owner_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_owner_invitations FORCE ROW LEVEL SECURITY;

CREATE POLICY support_owner_invitations_platform_admin ON support_owner_invitations
  USING (current_setting('app.is_platform_admin', true) = 'true')
  WITH CHECK (current_setting('app.is_platform_admin', true) = 'true');

COMMIT;
