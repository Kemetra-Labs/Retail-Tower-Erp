/** 0145_catalog_change_log_writer_xid_idx (RT-1625): [the one valid index of catalog_change_log on (tenant_id, writer_xid, sequence), built CONCURRENTLY]. */
import { countValidIndexes, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0145_catalog_change_log_writer_xid_idx",
  probe: {
    measure: async (db) => [await countValidIndexes(db, ["idx_catalog_change_log_tenant_writer_xid"])],
    applied: ["1"],
    rolledBack: ["0"],
  },
};
