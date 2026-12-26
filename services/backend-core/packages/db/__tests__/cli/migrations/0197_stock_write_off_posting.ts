/** 0197_stock_write_off_posting (RTV-32): the write-off posting switch, the frozen postings and the new posting kind. */
import { countColumns, type MigrationEntry, type ProbeDb } from "../migration-probes";

const countPolicies = (db: ProbeDb): Promise<string> =>
  db.count(
    `SELECT COUNT(*)::text AS count FROM pg_policies
     WHERE schemaname = 'public' AND tablename IN ('write_off_postings', 'tenant_write_off_posting_settings')`,
  );

export const MIGRATION: MigrationEntry = {
  id: "0197_stock_write_off_posting",
  probe: {
    measure: async (db) => [
      await countColumns(db, "write_off_postings", ["erpnext_item_ref", "erpnext_warehouse_ref"]),
      await countPolicies(db),
    ],
    applied: ["2", "5"],
    rolledBack: ["0", "0"],
  },
};
