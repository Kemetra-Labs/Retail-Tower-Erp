/**
 * 0164_count_line_movement_unclear (RTV-37): [count_sessions.submit_snapshot, the refusal CHECK that allows
 * `count_line_movement_unclear`].
 */
import { countColumns, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0164_count_line_movement_unclear",
  probe: {
    measure: async (db) => [
      await countColumns(db, "count_sessions", ["submit_snapshot"]),
      await db.count(
        `SELECT COUNT(*)::text AS count FROM pg_constraint
          WHERE conname = 'count_session_lines_refusal_allowed'
            AND pg_get_constraintdef(oid) LIKE '%count_line_movement_unclear%'`,
      ),
    ],
    applied: ["1", "1"],
    rolledBack: ["0", "0"],
  },
};
