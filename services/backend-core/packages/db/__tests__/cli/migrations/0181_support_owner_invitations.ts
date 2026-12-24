/** 0181_support_owner_invitations (RTV-58): the table and its policy. */
import { countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["support_owner_invitations"];

export const MIGRATION: MigrationEntry = {
  id: "0181_support_owner_invitations",
  probe: {
    measure: async (db) => [await countTables(db, TABLES), await countPolicies(db, TABLES)],
    applied: ["1", "1"],
    rolledBack: ["0", "0"],
  },
};
