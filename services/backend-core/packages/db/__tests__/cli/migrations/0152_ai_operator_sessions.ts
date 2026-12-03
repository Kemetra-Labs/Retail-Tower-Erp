/**
 * 0152_ai_operator_sessions (RT-1699): [the `ai_operator_sessions` table and its three policies (SELECT, INSERT,
 * UPDATE; no DELETE)].
 */
import { countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["ai_operator_sessions"];

export const MIGRATION: MigrationEntry = {
  id: "0152_ai_operator_sessions",
  probe: {
    measure: async (db) => [await countTables(db, TABLES), await countPolicies(db, TABLES)],
    applied: ["1", "3"],
    rolledBack: ["0", "0"],
  },
};
