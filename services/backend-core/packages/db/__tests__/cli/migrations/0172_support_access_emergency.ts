/** 0172_support_access_emergency (RTV-58): the notices table, its 3 policies and the 5 grant columns. */
import { countColumns, countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["support_access_notices"];
const COLUMNS = ["contact_attempts", "staff_report", "reported_at", "reviewed_at", "reviewed_by_user_id"];

export const MIGRATION: MigrationEntry = {
  id: "0172_support_access_emergency",
  probe: {
    measure: async (db) => [
      await countTables(db, TABLES),
      await countPolicies(db, TABLES),
      await countColumns(db, "support_access_grants", COLUMNS),
    ],
    applied: ["1", "3", "5"],
    rolledBack: ["0", "0", "0"],
  },
};
