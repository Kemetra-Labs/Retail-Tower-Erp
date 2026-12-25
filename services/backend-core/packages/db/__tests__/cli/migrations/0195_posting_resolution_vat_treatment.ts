/** 0195_posting_resolution_vat_treatment (RTV-133): [the column, its validated CHECK]. */
import { countColumns, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0195_posting_resolution_vat_treatment",
  probe: {
    measure: async (db) => [
      await countColumns(db, "erpnext_posting_resolution", ["vat_treatment"]),
      await db.count(
        `SELECT COUNT(*)::text AS count FROM pg_constraint
         WHERE conname = $1 AND convalidated`,
        ["erpnext_posting_resolution_vat_treatment_valid"],
      ),
    ],
    applied: ["1", "1"],
    rolledBack: ["0", "0"],
  },
};
