/** 0175_support_owner_recoveries (RTV-58): the table, its 3 policies and the 2 notice columns. */
import { countColumns, countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["support_owner_recoveries"];

export const MIGRATION: MigrationEntry = {
  id: "0175_support_owner_recoveries",
  probe: {
    measure: async (db) => [
      await countTables(db, TABLES),
      await countPolicies(db, TABLES),
      await countColumns(db, "support_access_notices", ["recovery_id", "first_attempt_at"]),
    ],
    applied: ["1", "3", "2"],
    rolledBack: ["0", "0", "0"],
  },
};
