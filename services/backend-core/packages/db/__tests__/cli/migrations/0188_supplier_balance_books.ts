/** 0188_supplier_balance_books (RTV-87): the two columns of ERPNext's answer about the books and their CHECK. */
import { countColumns, countConstraints, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0188_supplier_balance_books",
  probe: {
    measure: async (db) => [
      await countColumns(db, "erpnext_supplier_balance_requests", ["books_history", "books_fiscal_years"]),
      await countConstraints(db, ["erpnext_supplier_balance_requests_books"]),
    ],
    applied: ["2", "1"],
    rolledBack: ["0", "0"],
  },
};
