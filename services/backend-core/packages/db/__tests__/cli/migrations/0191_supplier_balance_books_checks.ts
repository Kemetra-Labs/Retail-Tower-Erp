/** 0191_supplier_balance_books_checks (RTV-92): two more facts of the books answer, and their CHECK. */
import { countColumns, countConstraints, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0191_supplier_balance_books_checks",
  probe: {
    measure: async (db) => [
      await countColumns(db, "erpnext_supplier_balance_requests", ["books_immutable_ledger", "books_empty_check"]),
      await countConstraints(db, ["erpnext_supplier_balance_requests_books_checks"]),
    ],
    applied: ["2", "1"],
    rolledBack: ["0", "0"],
  },
};
