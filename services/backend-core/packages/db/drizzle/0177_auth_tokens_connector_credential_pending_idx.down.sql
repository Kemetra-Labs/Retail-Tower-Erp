-- 0177_auth_tokens_connector_credential_pending_idx.down.sql — reverses 0177 (RTV-119). One statement (see 0176 down).
DROP INDEX CONCURRENTLY IF EXISTS uq_auth_tokens_connector_credential_pending;
