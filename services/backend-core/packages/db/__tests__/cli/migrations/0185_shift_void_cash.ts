/** 0185_shift_void_cash (RTV-101): [the close's marker, the two tables, their SELECT + INSERT policies, their triggers]. */
import { countColumns, countPolicies, countTables, countTriggers, type MigrationEntry } from "../migration-probes";

const TABLES = ["shift_void_claims", "shift_void_lines"];

export const MIGRATION: MigrationEntry = {
  id: "0185_shift_void_cash",
  probe: {
    measure: async (db) => [
      await countColumns(db, "shift_closes", ["void_cash_reported"]),
      await countTables(db, TABLES),
      await countPolicies(db, TABLES),
      await countTriggers(db, TABLES.flatMap((t) => [`${t}_append_only_row`, `${t}_append_only_truncate`])),
    ],
    applied: ["1", "2", "4", "4"],
    rolledBack: ["0", "0", "0", "0"],
  },
};
