/** 0147_device_event_seq (RT-1636): [its table, its two policies, the two device_health columns, their constraints]. */
import { countColumns, countConstraints, countPolicies, countTables, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0147_device_event_seq",
  probe: {
    measure: async (db) => [
      await countTables(db, ["device_event_seqs"]),
      await countPolicies(db, ["device_event_seqs"]),
      await countColumns(db, "device_health", ["device_seq_floor", "device_seq_last_issued"]),
      await countConstraints(db, ["device_health_device_seq_consistent", "device_health_device_seq_bounds"]),
    ],
    applied: ["1", "2", "2", "2"],
    rolledBack: ["0", "0", "0", "0"],
  },
};
