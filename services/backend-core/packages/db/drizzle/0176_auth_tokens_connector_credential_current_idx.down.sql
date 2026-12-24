-- 0176_auth_tokens_connector_credential_current_idx.down.sql — reverses 0176 (RTV-119). One statement: DROP INDEX
-- CONCURRENTLY cannot run inside a transaction block. IF EXISTS so a rollback after a failed build still completes.
DROP INDEX CONCURRENTLY IF EXISTS uq_auth_tokens_connector_credential_current;
