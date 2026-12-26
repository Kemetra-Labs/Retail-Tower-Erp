/** 0202_sale_pricing_capture_untrusted_episode_idx (RTV-20 B5): partial index on sale_line_pricing_capture (tenant_id, store_id, untrusted_episode) built CONCURRENTLY. */
import { countValidIndexes, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0202_sale_pricing_capture_untrusted_episode_idx",
  probe: {
    measure: async (db) => [await countValidIndexes(db, ["idx_sale_line_pricing_capture_untrusted_episode"])],
    applied: ["1"],
    rolledBack: ["0"],
  },
};
