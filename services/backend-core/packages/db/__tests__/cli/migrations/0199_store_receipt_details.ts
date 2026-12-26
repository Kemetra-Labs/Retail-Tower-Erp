/** 0200_store_receipt_details (RTV-166): the append-only receipt detail revisions and their two tenant policies. */
import type { MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0200_store_receipt_details",
  probe: {
    measure: async (db) => [
      await db.count(
        `SELECT COUNT(*)::text AS count FROM pg_policies
         WHERE schemaname = 'public' AND tablename = 'store_receipt_detail_revisions'`,
      ),
    ],
    applied: ["2"],
    rolledBack: ["0"],
  },
};
