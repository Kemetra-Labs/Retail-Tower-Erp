/** 0196_sync_failure_alert_waiting (RTV-153): till and posting alert windows: the device column's checks and the new dedup index. */
import { countConstraints, countValidIndexes, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0196_sync_failure_alert_waiting",
  probe: {
    measure: async (db) => [
      await countConstraints(db, [
        "sync_failure_alert_windows_device_scope",
        "fk_sync_failure_alert_windows_device",
      ]),
      await countValidIndexes(db, ["sync_failure_alert_windows_dedup_uidx"]),
    ],
    applied: ["2", "1"],
    rolledBack: ["0", "0"],
  },
};
