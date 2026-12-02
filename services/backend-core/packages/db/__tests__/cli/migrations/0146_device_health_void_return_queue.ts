/** 0146_device_health_void_return_queue (RT-1635): [its four nullable device_health columns, their three CHECKs]. */
import { countColumns, countConstraints, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0146_device_health_void_return_queue",
  probe: {
    measure: async (db) => [
      await countColumns(db, "device_health", [
        "void_queue_pending",
        "void_queue_held",
        "return_queue_pending",
        "return_queue_held",
      ]),
      await countConstraints(db, [
        "device_health_void_return_queue_bounds",
        "device_health_void_queue_consistent",
        "device_health_return_queue_consistent",
      ]),
    ],
    applied: ["4", "3"],
    rolledBack: ["0", "0"],
  },
};
