-- 0179_auth_tokens_connector_credential_old_idx_drop.down.sql — reverses 0179 (RTV-119): builds the 0021, 0140 and 0141
-- indexes again, before 0178 and 0177 down drop their replacements, so the one-current rule holds throughout. It fails
-- with unique_violation while any registration still has a waiting replacement next to its current credential; revoke or
-- promote it first. Nothing is changed then. Plain builds in one transaction: writes to auth_tokens wait for them.

BEGIN;

SET LOCAL lock_timeout = '2s';

CREATE UNIQUE INDEX IF NOT EXISTS uq_auth_tokens_active_connector_credential
  ON auth_tokens (connector_registration_id)
  WHERE scope = 'connector' AND revoked_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_auth_tokens_current_connector_credential
  ON auth_tokens (connector_registration_id)
  WHERE scope = 'connector' AND revoked_at IS NULL AND pending_rotation_request_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_auth_tokens_pending_connector_credential
  ON auth_tokens (connector_registration_id)
  WHERE scope = 'connector' AND revoked_at IS NULL AND pending_rotation_request_id IS NOT NULL;

COMMIT;
