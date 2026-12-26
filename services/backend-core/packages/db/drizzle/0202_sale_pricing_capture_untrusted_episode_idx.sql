-- 0202_sale_pricing_capture_untrusted_episode_idx.sql
--
-- RTV-20 B5 (spec 043 §9.3). [GATED: migration]
-- Partial index on sale_line_pricing_capture for retroactive clock-incident
-- revalidation (`revalidateDeviceEpisodesOnIncidents`) by (tenant_id, store_id, untrusted_episode).
--
-- One statement, CONCURRENTLY (the 0064 / 0102 / 0145 pattern): takes SHARE
-- UPDATE EXCLUSIVE, blocking no reads or writes. A failed build leaves an
-- INVALID index: drop it with the down file and re-run.
--
-- DATA-LIFECYCLE CLASSIFICATION (§XIV): an index only; no new data.
--
-- Reversible via 0202_sale_pricing_capture_untrusted_episode_idx.down.sql.

CREATE INDEX CONCURRENTLY idx_sale_line_pricing_capture_untrusted_episode
  ON sale_line_pricing_capture (tenant_id, store_id, untrusted_episode)
  WHERE untrusted_episode IS NOT NULL;
