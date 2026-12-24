/** 0170_count_approved_zone (RTV-70): [the zone an approval was checked against, its CHECK]. */
import { countColumns, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0170_count_approved_zone",
  probe: {
    measure: async (db) => [
      await countColumns(db, "count_sessions", ["approved_site_timezone"]),
      await db.count(
        `SELECT COUNT(*)::text AS count FROM pg_constraint WHERE conname = 'count_sessions_approved_site_timezone_len'`,
      ),
    ],
    applied: ["1", "1"],
    rolledBack: ["0", "0"],
  },
};
