-- 0152_ai_operator_sessions.down.sql
--
-- RT-1699: reverses 0152 by dropping `ai_operator_sessions` only. Every AI
-- operator session lives at most 900 s and holds no business fact, so the
-- drop ends live AI sessions and loses nothing the POS cannot re-mint.

BEGIN;

DROP TABLE IF EXISTS ai_operator_sessions;

COMMIT;
