/** 0189_supplier_balance_opening_documents (RTV-90): the opening documents ERPNext holds, and their CHECK. */
import { countColumns, countConstraints, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0189_supplier_balance_opening_documents",
  probe: {
    measure: async (db) => [
      await countColumns(db, "erpnext_supplier_balance_requests", ["opening_documents"]),
      await countConstraints(db, ["erpnext_supplier_balance_requests_opening_documents"]),
    ],
    applied: ["1", "1"],
    rolledBack: ["0", "0"],
  },
};
