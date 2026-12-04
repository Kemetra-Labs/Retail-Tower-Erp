/**
 * 0158_books_cutover (RT-1702): the opening balance batch and part tables and their 6 policies (tenant SELECT, tenant
 * INSERT, platform SELECT on each), plus the opening kinds in the posting status CHECKs.
 */
import { countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["books_cutover_batches", "books_cutover_parts"];

export const MIGRATION: MigrationEntry = {
  id: "0158_books_cutover",
  probe: {
    measure: async (db) => [await countTables(db, TABLES), await countPolicies(db, TABLES)],
    applied: ["2", "6"],
    rolledBack: ["0", "0"],
  },
};
