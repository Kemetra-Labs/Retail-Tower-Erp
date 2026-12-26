-- 0202_sale_pricing_capture_untrusted_episode_idx.down.sql
--
-- RTV-20 B5 -- reverses 0202_sale_pricing_capture_untrusted_episode_idx.sql.
-- One statement, CONCURRENTLY. IF EXISTS makes rollback rerunnable.

DROP INDEX CONCURRENTLY IF EXISTS idx_sale_line_pricing_capture_untrusted_episode;
