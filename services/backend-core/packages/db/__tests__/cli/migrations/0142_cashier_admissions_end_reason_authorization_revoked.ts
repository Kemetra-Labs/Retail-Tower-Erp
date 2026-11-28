/** 0142_cashier_admissions_end_reason_authorization_revoked (RT-1619): the cashier_admissions end-reason CHECK admits `authorization_revoked`. */
import type { MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0142_cashier_admissions_end_reason_authorization_revoked",
  probe: {
    // The constraint exists before and after; its definition is what 0142 changes.
    measure: async (db) => [
      await db.count(
        `SELECT COUNT(*)::text AS count FROM pg_constraint
          WHERE conname = 'cashier_admissions_end_reason_valid'
            AND pg_get_constraintdef(oid) LIKE '%authorization_revoked%'`,
      ),
    ],
    applied: ["1"],
    rolledBack: ["0"],
  },
};
