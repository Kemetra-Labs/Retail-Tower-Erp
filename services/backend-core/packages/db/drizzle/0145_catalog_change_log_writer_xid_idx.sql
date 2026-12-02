-- 0145_catalog_change_log_writer_xid_idx.sql
--
-- Jira RT-1625, `[GATED: migration]`, the same authorization as 0144. Depends on 0144
-- (`catalog_change_log.writer_xid`).
--
-- idx_catalog_change_log_tenant_writer_xid (tenant_id, writer_xid, sequence): the delta-read access path
-- after RT-1625, `WHERE tenant_id = T AND (writer_xid, sequence) > (X, Q) AND writer_xid < xmin`. The 0015
-- index (tenant_id, sequence) stays: the snapshot head and per-row provenance still read by sequence.
--
-- One statement, CONCURRENTLY (the 0064 / 0102 pattern): the runner sends each file as one query and wraps a
-- multi-statement file in a transaction block, which CREATE INDEX CONCURRENTLY refuses. The build takes
-- SHARE UPDATE EXCLUSIVE, which blocks no catalog read or write. A failed build leaves an INVALID index:
-- drop it with the down file and re-run. No IF NOT EXISTS: an invalid leftover must fail loudly.
--
-- DATA-LIFECYCLE CLASSIFICATION (§XIV): an index only; no new data.
--
-- Reversible via 0145_catalog_change_log_writer_xid_idx.down.sql.

CREATE INDEX CONCURRENTLY idx_catalog_change_log_tenant_writer_xid
  ON catalog_change_log (tenant_id, writer_xid, sequence);
