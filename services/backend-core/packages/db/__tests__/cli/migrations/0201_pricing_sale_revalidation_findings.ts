/**
 * 0201_pricing_sale_revalidation_findings (RTV-20 B5): the revalidation findings table,
 * its policies (SELECT + INSERT) and its append-only function.
 */
import { countFunctions, countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["pricing_sale_line_findings"];

export const MIGRATION: MigrationEntry = {
  id: "0201_pricing_sale_revalidation_findings",
  probe: {
    measure: async (db) => [
      await countTables(db, TABLES),
      await countPolicies(db, TABLES),
      await countFunctions(db, ["pricing_sale_line_findings_append_only"]),
    ],
    applied: ["1", "2", "1"],
    rolledBack: ["0", "0", "0"],
  },
};
