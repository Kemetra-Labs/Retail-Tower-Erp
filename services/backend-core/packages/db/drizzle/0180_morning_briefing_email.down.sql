-- Reverses 0180_morning_briefing_email.sql. Every opt-in and delivery record is lost.
BEGIN;
SET LOCAL lock_timeout = '2s';
DROP TABLE IF EXISTS morning_briefing_deliveries;
DROP TABLE IF EXISTS morning_briefing_subscriptions;
COMMIT;
