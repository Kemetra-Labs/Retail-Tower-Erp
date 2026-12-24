/** 0168_purchase_orders (RTV-59): the two order tables with their 6 policies. */
import { countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["purchase_orders", "purchase_order_lines"];

export const MIGRATION: MigrationEntry = {
  id: "0168_purchase_orders",
  probe: {
    measure: async (db) => [await countTables(db, TABLES), await countPolicies(db, TABLES)],
    applied: ["2", "6"],
    rolledBack: ["0", "0"],
  },
};
