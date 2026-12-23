/**
 * 0163_pos_pricing_stream_state (RTV-20 B2): the three POS pricing stream tables and their 7 policies (SELECT and
 * INSERT on each, UPDATE on the device state), plus `critical` on change_sets and pricing_revisions.
 */
import { countColumns, countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["pricing_offline_policy_revisions", "pricing_device_revision_state", "pricing_device_clock_incidents"];

export const MIGRATION: MigrationEntry = {
  id: "0163_pos_pricing_stream_state",
  probe: {
    measure: async (db) => [
      await countTables(db, TABLES),
      await countPolicies(db, TABLES),
      await countColumns(db, "change_sets", ["critical"]),
      await countColumns(db, "pricing_revisions", ["critical"]),
    ],
    applied: ["3", "7", "1", "1"],
    rolledBack: ["0", "0", "0", "0"],
  },
};
