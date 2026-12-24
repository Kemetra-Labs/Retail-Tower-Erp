-- 0178_auth_tokens_connector_credential_pending_idx.down.sql — reverses 0178 (RTV-119). One statement (see 0177 down).
DROP INDEX CONCURRENTLY IF EXISTS uq_auth_tokens_connector_credential_pending;
