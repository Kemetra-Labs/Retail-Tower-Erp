/** 0193_erpnext_batch_reported_expiry (RTV-131): ERPNext's last read date of a batch on the edge map, its shape check and UPDATE policy. */
import { countColumns, countConstraints, type MigrationEntry, type ProbeDb } from "../migration-probes";

const COLUMNS = ["erp_expiry_date", "erp_expiry_read_at", "erp_expiry_store_id"];

const countUpdatePolicy = (db: ProbeDb): Promise<string> =>
  db.count(
    `SELECT COUNT(*)::text AS count FROM pg_policies
     WHERE schemaname = 'public' AND policyname = 'erpnext_tracking_map_tenant_update'`,
  );

export const MIGRATION: MigrationEntry = {
  id: "0193_erpnext_batch_reported_expiry",
  probe: {
    measure: async (db) => [
      await countColumns(db, "erpnext_tracking_map", COLUMNS),
      await countConstraints(db, ["erpnext_tracking_map_erp_expiry_shape"]),
      await countUpdatePolicy(db),
    ],
    applied: ["3", "1", "1"],
    rolledBack: ["0", "0", "0"],
  },
};
