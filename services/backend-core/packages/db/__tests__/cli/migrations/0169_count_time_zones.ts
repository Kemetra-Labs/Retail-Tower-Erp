/** 0169_count_time_zones (RTV-44): [the site zone and its two stamps, stores.timezone_changed_at, the two CHECKs]. */
import { countColumns, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0169_count_time_zones",
  probe: {
    measure: async (db) => [
      await countColumns(db, "connector_health", [
        "site_timezone",
        "site_timezone_reported_at",
        "site_timezone_since",
      ]),
      await countColumns(db, "stores", ["timezone_changed_at"]),
      await db.count(
        `SELECT COUNT(*)::text AS count FROM pg_constraint
          WHERE conname IN ('connector_health_site_timezone_len', 'connector_health_site_timezone_stamps')`,
      ),
    ],
    applied: ["3", "1", "2"],
    rolledBack: ["0", "0", "0"],
  },
};
