/** 0192_erpnext_item_setup (RTV-147): the item setup setting, requests and product states, with their 10 policies. */
import { countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["erpnext_item_setup_settings", "erpnext_item_setup_requests", "erpnext_item_setup_products"];

export const MIGRATION: MigrationEntry = {
  id: "0192_erpnext_item_setup",
  probe: {
    measure: async (db) => [await countTables(db, TABLES), await countPolicies(db, TABLES)],
    applied: ["3", "10"],
    rolledBack: ["0", "0"],
  },
};
