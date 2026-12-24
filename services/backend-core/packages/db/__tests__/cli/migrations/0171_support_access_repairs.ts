/** 0171_support_access_repairs (RTV-58): the two repair columns. */
import { countColumns, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0171_support_access_repairs",
  probe: {
    measure: async (db) => [await countColumns(db, "support_access_grants", ["repair_group", "parent_grant_id"])],
    applied: ["2"],
    rolledBack: ["0"],
  },
};
