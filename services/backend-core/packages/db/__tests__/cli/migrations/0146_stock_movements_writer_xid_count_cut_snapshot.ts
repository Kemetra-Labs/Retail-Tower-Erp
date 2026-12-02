/** 0146_stock_movements_writer_xid_count_cut_snapshot (RT-1634): [stock_movements.writer_xid, count_sessions.cut_snapshot]. */
import { countColumns, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0146_stock_movements_writer_xid_count_cut_snapshot",
  probe: {
    measure: async (db) => [
      await countColumns(db, "stock_movements", ["writer_xid"]),
      await countColumns(db, "count_sessions", ["cut_snapshot"]),
    ],
    applied: ["1", "1"],
    rolledBack: ["0", "0"],
  },
};
