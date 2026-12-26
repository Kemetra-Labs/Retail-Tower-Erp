/**
 * 0197_sale_pricing_capture (RTV-20 B5): the till's pricing evidence tables, their
 * policies (SELECT + INSERT each) and their append-only function.
 */
import { countFunctions, countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["sale_line_pricing_capture", "sale_pricing_context"];

export const MIGRATION: MigrationEntry = {
  id: "0197_sale_pricing_capture",
  probe: {
    measure: async (db) => [
      await countTables(db, TABLES),
      await countPolicies(db, TABLES),
      await countFunctions(db, ["sale_pricing_capture_append_only"]),
    ],
    applied: ["2", "4", "1"],
    rolledBack: ["0", "0", "0"],
  },
};
