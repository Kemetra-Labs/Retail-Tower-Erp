/** 0195_sync_failure_alert_opening (RTV-93): business-wide alert windows: the store check and their two dedup indexes. */
import { countConstraints, countValidIndexes, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0195_sync_failure_alert_opening",
  probe: {
    measure: async (db) => [
      await countConstraints(db, ["sync_failure_alert_windows_store_scope"]),
      await countValidIndexes(db, [
        "sync_failure_alert_windows_business_dedup_uidx",
        "sync_failure_alert_windows_business_one_open_uidx",
      ]),
    ],
    applied: ["1", "2"],
    rolledBack: ["0", "0"],
  },
};
