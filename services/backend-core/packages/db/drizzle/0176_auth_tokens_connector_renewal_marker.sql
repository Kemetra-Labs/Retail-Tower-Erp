-- 0176_auth_tokens_connector_renewal_marker.sql — RTV-119, `[GATED: migration]` (follows 0141, legacy RT-1362 S2).
-- A Connector may renew its own credential. The replacement is PENDING until Backend-Core first accepts a call
-- authenticated with it, exactly like the pending credential of 0139, but no `credential.rotate` request issued it.
--
--   pending_rotation_kind = 'connector.renew'  with pending_rotation_request_id NULL: the replacement a Connector asked
--                                              for with its own current credential. The 0139 composite FK is MATCH
--                                              SIMPLE, so it does not apply to a row with no request id.
--   pending_rotation_kind = 'credential.rotate' keeps its meaning and its request id.
--
-- The new CHECK replaces `auth_tokens_pending_rotation_shape`. Added NOT VALID and validated in its own transaction
-- (the 0139 lock discipline: ACCESS EXCLUSIVE only for the catalog change, SHARE UPDATE EXCLUSIVE for the scan). No
-- column, no backfill, no row changes. Re-runnable.
--
-- Rollback: 0176_auth_tokens_connector_renewal_marker.down.sql (after 0179, 0178 and 0177 down).

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_pending_credential_shape;
ALTER TABLE auth_tokens
  ADD CONSTRAINT auth_tokens_pending_credential_shape
    CHECK (
      (pending_rotation_kind IS NULL AND pending_rotation_request_id IS NULL)
      OR (pending_rotation_kind IS NOT NULL
          AND scope = 'connector' AND connector_registration_id IS NOT NULL AND tenant_id IS NOT NULL
          AND ((pending_rotation_kind = 'credential.rotate' AND pending_rotation_request_id IS NOT NULL)
               OR (pending_rotation_kind = 'connector.renew' AND pending_rotation_request_id IS NULL)))
    )
    NOT VALID;
ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_pending_rotation_shape;

COMMIT;

BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE auth_tokens VALIDATE CONSTRAINT auth_tokens_pending_credential_shape;
COMMIT;
