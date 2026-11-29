/**
 * 0143_cashier_authorization_losses (RT-1621): [the `cashier_authorization_losses` table and its
 * two policies (SELECT, INSERT; no UPDATE, no DELETE)].
 */
import { countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["cashier_authorization_losses"];

export const MIGRATION: MigrationEntry = {
  id: "0143_cashier_authorization_losses",
  probe: {
    measure: async (db) => [await countTables(db, TABLES), await countPolicies(db, TABLES)],
    applied: ["1", "2"],
    rolledBack: ["0", "0"],
  },
};
