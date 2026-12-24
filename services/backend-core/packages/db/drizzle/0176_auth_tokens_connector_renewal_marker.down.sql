-- 0176_auth_tokens_connector_renewal_marker.down.sql — reverses 0176 (RTV-119). Run 0179, 0178 and 0177 down first.
--
-- Refuses (P0001) while a renewal is waiting (an unrevoked 'connector.renew' credential): promote or revoke it first. A
-- revoked one only loses its marker, because the 0139 CHECK does not know that kind. The check and the update must see
-- every tenant under FORCE RLS as the NOSUPERUSER owner, so both settings of the 0139 down are used (transaction-local).

BEGIN;

SET LOCAL lock_timeout = '2s';

LOCK TABLE auth_tokens IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  n bigint;
BEGIN
  PERFORM set_config('app.is_platform_admin', 'true', true);
  PERFORM set_config('app.current_tenant', '00000000-0000-0000-0000-000000000000', true);
  SELECT count(*) INTO n FROM auth_tokens WHERE pending_rotation_kind = 'connector.renew' AND revoked_at IS NULL;
  IF n > 0 THEN
    RAISE EXCEPTION '0176 down refused: % waiting connector renewal(s) exist', n;
  END IF;
  UPDATE auth_tokens SET pending_rotation_kind = NULL WHERE pending_rotation_kind = 'connector.renew';
  PERFORM set_config('app.is_platform_admin', 'false', true);
END
$$;

ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_pending_credential_shape;
ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_pending_rotation_shape;
ALTER TABLE auth_tokens
  ADD CONSTRAINT auth_tokens_pending_rotation_shape
    CHECK ((pending_rotation_request_id IS NULL) = (pending_rotation_kind IS NULL)
           AND (pending_rotation_kind IS NULL OR pending_rotation_kind = 'credential.rotate')
           AND (pending_rotation_request_id IS NULL
                OR (scope = 'connector' AND connector_registration_id IS NOT NULL AND tenant_id IS NOT NULL)));

COMMIT;
