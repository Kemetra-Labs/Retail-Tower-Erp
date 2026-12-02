/** 0144_catalog_change_log_writer_xid (RT-1625): [the `writer_xid` column of catalog_change_log]. */
import { countColumns, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0144_catalog_change_log_writer_xid",
  probe: {
    measure: async (db) => [await countColumns(db, "catalog_change_log", ["writer_xid"])],
    applied: ["1"],
    rolledBack: ["0"],
  },
};
