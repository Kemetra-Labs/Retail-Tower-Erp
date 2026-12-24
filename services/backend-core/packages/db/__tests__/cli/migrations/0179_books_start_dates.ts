/** 0179_books_start_dates (RTV-81): the start date table and its 3 policies (tenant SELECT and INSERT, platform SELECT). */
import { countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["books_start_dates"];

export const MIGRATION: MigrationEntry = {
  id: "0179_books_start_dates",
  probe: {
    measure: async (db) => [await countTables(db, TABLES), await countPolicies(db, TABLES)],
    applied: ["1", "3"],
    rolledBack: ["0", "0"],
  },
};
