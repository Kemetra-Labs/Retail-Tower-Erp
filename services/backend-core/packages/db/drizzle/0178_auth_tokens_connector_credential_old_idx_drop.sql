-- 0178_auth_tokens_connector_credential_old_idx_drop.sql — RTV-119, `[GATED: migration]` (follows 0177). Drops the three
-- indexes that 0176 and 0177 replace: the 0021 one-unrevoked-credential rule, which refuses any pending credential next to
-- a current one, and 0140 and 0141, which tell the two apart by request id. The rule that stays: at most one CURRENT and
-- at most one PENDING unrevoked connector credential per registration.
--
-- One short transaction under lock_timeout 2s: each DROP INDEX is a catalog change that holds ACCESS EXCLUSIVE on
-- auth_tokens only until COMMIT, and all three go together, so no reader sees a mix. The readers of this table take the
-- credential with no marker as the current one from the release that carries this migration. An older API image keeps
-- working: nothing writes a second credential while the renewal switch is off. One answer differs there: issuing a second
-- credential by hand is still refused by 0176, but as a 500, because that image does not know the index name (409 before).
--
-- Rollback: 0178_auth_tokens_connector_credential_old_idx_drop.down.sql.

BEGIN;

SET LOCAL lock_timeout = '2s';

DROP INDEX IF EXISTS uq_auth_tokens_active_connector_credential;
DROP INDEX IF EXISTS uq_auth_tokens_current_connector_credential;
DROP INDEX IF EXISTS uq_auth_tokens_pending_connector_credential;

COMMIT;
