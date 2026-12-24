/**
 * 0183_approval_request_kinds (RTV-46): the kind and barred approver of a request, three new tables with a SELECT and an
 * INSERT policy each, and the trigger that keeps other kinds out of the write-off records.
 */
import { countColumns, countPolicies, countTables, countTriggers, type MigrationEntry } from "../migration-probes";

const TABLES = ["supplier_return_requests", "supplier_return_request_lines", "transfer_short_close_requests"];

export const MIGRATION: MigrationEntry = {
  id: "0183_approval_request_kinds",
  probe: {
    measure: async (db) => [
      await countTables(db, TABLES),
      await countPolicies(db, TABLES),
      await countColumns(db, "write_off_requests", ["kind", "barred_approver_id"]),
      await countTriggers(db, ["write_off_records_request_kind"]),
    ],
    applied: ["3", "6", "2", "1"],
    rolledBack: ["0", "0", "0", "0"],
  },
};
