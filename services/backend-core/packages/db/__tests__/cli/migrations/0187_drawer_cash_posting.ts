/**
 * 0187_drawer_cash_posting (RTV-111): the per-tenant switch table and its 3 policies (tenant SELECT, INSERT, UPDATE), the
 * yes or no on the shift and the posting day on its movements and its close.
 */
import { countColumns, countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["tenant_drawer_cash_settings"];

export const MIGRATION: MigrationEntry = {
  id: "0187_drawer_cash_posting",
  probe: {
    measure: async (db) => [
      await countTables(db, TABLES),
      await countPolicies(db, TABLES),
      await countColumns(db, "shifts", ["posts_drawer_cash"]),
      await countColumns(db, "shift_cash_movements", ["posting_date", "posting_date_corrected"]),
      await countColumns(db, "shift_closes", ["posting_date", "posting_date_corrected"]),
    ],
    applied: ["1", "3", "1", "2", "2"],
    rolledBack: ["0", "0", "0", "0", "0"],
  },
};
