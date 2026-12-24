-- 0177_auth_tokens_connector_credential_pending_idx — RTV-119, `[GATED: migration]` (follows 0176). At most ONE PENDING
-- unrevoked connector credential per registration, whichever kind issued it (`pending_rotation_kind IS NOT NULL`), so a
-- Connector's own renewal and a `credential.rotate` can never both wait. It replaces 0141, which 0178 drops. No
-- unrevoked row has a marker yet, so the build finds nothing to refuse. Single-statement CONCURRENTLY and NO
-- `IF NOT EXISTS`, for the same reasons as 0176.
CREATE UNIQUE INDEX CONCURRENTLY uq_auth_tokens_connector_credential_pending ON auth_tokens (connector_registration_id) WHERE scope = 'connector' AND revoked_at IS NULL AND pending_rotation_kind IS NOT NULL;
