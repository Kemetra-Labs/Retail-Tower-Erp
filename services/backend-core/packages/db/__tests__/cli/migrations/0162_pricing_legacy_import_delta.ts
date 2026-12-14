/**
 * 0162_pricing_legacy_import_delta (RT-1485 PR-16a-2b, spec 044 §4.3; owner decision 2026-11-23 "A: amend 0123"):
 * one UNPUBLISHED legacy import per tenant instead of one live one, and a legacy import may be any revision. The
 * probe counts the two unique indexes: the new one present and 0123's gone when applied, the reverse after the down.
 */
import { countIndexes, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0162_pricing_legacy_import_delta",
  probe: {
    measure: async (db) => [
      await countIndexes(db, ["ux_change_sets_one_open_legacy_import"]),
      await countIndexes(db, ["ux_change_sets_one_legacy_import"]),
    ],
    applied: ["1", "0"],
    rolledBack: ["0", "1"],
  },
};
