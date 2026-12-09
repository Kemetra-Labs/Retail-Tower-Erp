/**
 * 0161_sale_line_discount_approver_check (owner decision 2026-12-09, security audit, "accept and flag"; no Jira
 * issue): the `discount_approver_check` column of `sale_lines` and its CHECK. The probe counts them: present when
 * applied, gone after the down.
 */
import { countColumns, countConstraints, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0161_sale_line_discount_approver_check",
  probe: {
    measure: async (db) => [
      await countColumns(db, "sale_lines", ["discount_approver_check"]),
      await countConstraints(db, ["sale_lines_discount_approver_check_allowed"]),
    ],
    applied: ["1", "1"],
    rolledBack: ["0", "0"],
  },
};
