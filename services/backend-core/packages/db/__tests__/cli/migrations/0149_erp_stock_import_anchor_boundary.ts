/** 0149_erp_stock_import_anchor_boundary (RT-1630): [the findings kind CHECK that admits `anchor_boundary`]. */
import type { MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0149_erp_stock_import_anchor_boundary",
  probe: {
    measure: async (db) => [
      await db.count(
        `SELECT COUNT(*)::text AS count FROM pg_constraint
          WHERE conrelid = 'erp_stock_import_findings'::regclass
            AND conname = 'erp_stock_import_findings_kind_allowed'
            AND convalidated
            AND pg_get_constraintdef(oid) LIKE '%anchor_boundary%'`,
      ),
    ],
    applied: ["1"],
    rolledBack: ["0"],
  },
};
