/** 0188_posting_closed_reason (RTV-92): why a posting row is closed without having failed, and its CHECK. */
import { countColumns, countConstraints, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0188_posting_closed_reason",
  probe: {
    measure: async (db) => [
      await countColumns(db, "erpnext_posting_status", ["closed_reason"]),
      await countConstraints(db, ["erpnext_posting_status_closed_reason"]),
    ],
    applied: ["1", "1"],
    rolledBack: ["0", "0"],
  },
};
