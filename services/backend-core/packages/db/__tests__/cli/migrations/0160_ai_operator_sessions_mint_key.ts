/**
 * 0160_ai_operator_sessions_mint_key (RT-1700): [the `mint_key_hash` column of `ai_operator_sessions`, its length
 * CHECK and its partial index].
 */
import { countColumns, countConstraints, countIndexes, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0160_ai_operator_sessions_mint_key",
  probe: {
    measure: async (db) => [
      await countColumns(db, "ai_operator_sessions", ["mint_key_hash"]),
      await countConstraints(db, ["ai_operator_sessions_mint_key_hash_len"]),
      await countIndexes(db, ["idx_ai_operator_sessions_mint_key"]),
    ],
    applied: ["1", "1", "1"],
    rolledBack: ["0", "0", "0"],
  },
};
