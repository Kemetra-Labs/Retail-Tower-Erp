/**
 * 0151_lost_demand_events (RT-1695): [the `lost_demand_events` table and its two policies (SELECT, INSERT; no
 * UPDATE, no DELETE)].
 */
import { countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["lost_demand_events"];

export const MIGRATION: MigrationEntry = {
  id: "0151_lost_demand_events",
  probe: {
    measure: async (db) => [await countTables(db, TABLES), await countPolicies(db, TABLES)],
    applied: ["1", "2"],
    rolledBack: ["0", "0"],
  },
};
