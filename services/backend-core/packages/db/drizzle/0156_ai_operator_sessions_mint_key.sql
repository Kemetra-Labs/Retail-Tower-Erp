-- 0156_ai_operator_sessions_mint_key.sql
--
-- RT-1700 — `[GATED: migration]`. RT-1645 slice d (Confluence 104988673 §3.1).
-- Adds the mint idempotency key to `ai_operator_sessions` (0152, RT-1699).
--
-- `posMintCashierAiSession` requires an `idempotency_key`
-- (pos-cashier-ai-sessions.openapi.yaml): the same key with the same body
-- replays the session while it is live, and the same key with a different
-- body is a 409. The body is (admission_id, user_id), which the row already
-- holds, so the only missing fact is the key itself. `mint_key_hash` is
-- sha256(idempotency_key); the raw key is never stored or logged. The replay
-- window is the session's own lifetime (at most 900 s), so no separate
-- replay table and no sweeper are needed.
--
-- Nullable: rows minted before this column have no key and are never a
-- replay target. Not unique: after a session ends, a retry with the same key
-- is evaluated as new and may insert a second row with the same digest; the
-- lookup reads the latest row of (tenant, device, key).
--
-- Grants: unchanged (the column is covered by the table's SELECT, INSERT and
-- UPDATE grants). RLS: unchanged (the 0152 policies cover the new column).
--
-- Lock impact: ALTER TABLE takes ACCESS EXCLUSIVE on ai_operator_sessions
-- only, a small table (one live row per admitted cashier with an open AI
-- panel; rows live at most 900 s). Adding a nullable column with no default
-- rewrites nothing. lock_timeout 2s fails the migration instead of queueing.
--
-- Reversal: 0156_ai_operator_sessions_mint_key.down.sql drops the index, the
-- CHECK and the column. The RT-1700 mint route reads and writes the column, so
-- roll the API back FIRST, then apply the down; with the column gone and the
-- runtime still deployed, every mint fails.

BEGIN;

SET LOCAL lock_timeout = '2s';

ALTER TABLE ai_operator_sessions
  ADD COLUMN IF NOT EXISTS mint_key_hash BYTEA,
  ADD CONSTRAINT ai_operator_sessions_mint_key_hash_len
    CHECK (mint_key_hash IS NULL OR octet_length(mint_key_hash) = 32);

CREATE INDEX IF NOT EXISTS idx_ai_operator_sessions_mint_key
  ON ai_operator_sessions (tenant_id, device_id, mint_key_hash)
  WHERE mint_key_hash IS NOT NULL;

COMMIT;
