-- 0160_ai_operator_sessions_mint_key.down.sql — reverses 0160 (RT-1700).
BEGIN;
SET LOCAL lock_timeout = '2s';
DROP INDEX IF EXISTS idx_ai_operator_sessions_mint_key;
ALTER TABLE ai_operator_sessions
  DROP CONSTRAINT IF EXISTS ai_operator_sessions_mint_key_hash_len,
  DROP COLUMN IF EXISTS mint_key_hash;
COMMIT;
