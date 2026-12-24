/**
 * 0165_supplier_balance (RTV-42): the three supplier balance tables, the posting waits and the payment credits, with
 * their 14 policies.
 */
import { countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = [
  "erpnext_supplier_balance_requests",
  "erpnext_supplier_balance_documents",
  "erpnext_supplier_balance_totals",
  "erpnext_posting_waits",
  "supplier_payment_credits",
];

export const MIGRATION: MigrationEntry = {
  id: "0165_supplier_balance",
  probe: {
    measure: async (db) => [await countTables(db, TABLES), await countPolicies(db, TABLES)],
    applied: ["5", "14"],
    rolledBack: ["0", "0"],
  },
};
