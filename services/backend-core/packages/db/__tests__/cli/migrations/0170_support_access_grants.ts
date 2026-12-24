/** 0170_support_access_grants (RTV-58): the table and its 3 policies. */
import { countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["support_access_grants"];

export const MIGRATION: MigrationEntry = {
  id: "0170_support_access_grants",
  probe: {
    measure: async (db) => [await countTables(db, TABLES), await countPolicies(db, TABLES)],
    applied: ["1", "3"],
    rolledBack: ["0", "0"],
  },
};
