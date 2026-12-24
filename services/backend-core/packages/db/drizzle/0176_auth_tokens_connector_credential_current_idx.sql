-- 0176_auth_tokens_connector_credential_current_idx — RTV-119, `[GATED: migration]` (follows 0175). At most ONE CURRENT
-- unrevoked connector credential per registration, where CURRENT means no pending marker of ANY kind
-- (`pending_rotation_kind IS NULL`). 0140 tests the request id instead, so it would count a waiting 'connector.renew'
-- credential as a second current one; 0178 drops it. Expiry is not in the predicate (now() is STABLE; the 0021 note).
-- A dedicated single-statement CONCURRENTLY migration (precedent 0140): auth_tokens is read on every bearer lookup. The
-- rows it covers already satisfy it (the 0021 index allows at most one unrevoked credential per registration).
-- Deliberately NO `IF NOT EXISTS` (see 0117): an interrupted build fails the retry until the INVALID index is dropped.
CREATE UNIQUE INDEX CONCURRENTLY uq_auth_tokens_connector_credential_current ON auth_tokens (connector_registration_id) WHERE scope = 'connector' AND revoked_at IS NULL AND pending_rotation_kind IS NULL;
