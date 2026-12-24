/**
 * 0173_count_late_sale_lines (RTV-43): [count_late_event_findings.sale_line_id, its three constraints, a nullable
 * effect_id].
 */
import { countColumns, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0173_count_late_sale_lines",
  probe: {
    measure: async (db) => [
      await countColumns(db, "count_late_event_findings", ["sale_line_id"]),
      await db.count(
        `SELECT COUNT(*)::text AS count FROM pg_constraint
          WHERE conname IN ('count_late_findings_one_source', 'uq_count_late_findings_session_sale_line',
                            'fk_count_late_findings_sale_line')`,
      ),
      await db.count(
        `SELECT COUNT(*)::text AS count FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'count_late_event_findings'
            AND column_name = 'effect_id' AND is_nullable = 'YES'`,
      ),
    ],
    applied: ["1", "3", "1"],
    rolledBack: ["0", "0", "0"],
  },
};
