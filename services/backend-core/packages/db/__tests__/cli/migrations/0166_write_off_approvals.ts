/**
 * 0166_write_off_approvals (RTV-28): the four write-off tables and their 9 policies (SELECT and INSERT on each, UPDATE
 * on the requests), the five limit columns of the tenant settings, and `stock_counts.writer_xid`.
 */
import { countColumns, countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["write_off_requests", "write_off_request_lines", "write_off_request_overlaps", "write_off_records"];
const LIMIT_COLUMNS = ["mode", "amount", "reason", "changed_at", "changed_by"].map((c) => `write_off_limit_${c}`);

export const MIGRATION: MigrationEntry = {
  id: "0166_write_off_approvals",
  probe: {
    measure: async (db) => [
      await countTables(db, TABLES),
      await countPolicies(db, TABLES),
      await countColumns(db, "tenant_inventory_settings", LIMIT_COLUMNS),
      await countColumns(db, "stock_counts", ["writer_xid"]),
    ],
    applied: ["4", "9", "5", "1"],
    rolledBack: ["0", "0", "0", "0"],
  },
};
