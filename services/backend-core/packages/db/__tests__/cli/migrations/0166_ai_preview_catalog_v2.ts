/** 0166_ai_preview_catalog_v2 (RTV-62): [the ai_preview@2 version, its features, its meters]. */
import type { MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0166_ai_preview_catalog_v2",
  probe: {
    measure: async (db) => [
      await db.count(`SELECT COUNT(*)::text AS count FROM ai_plan_catalog WHERE plan_code = 'ai_preview' AND catalog_version = 2`),
      await db.count(`SELECT COUNT(*)::text AS count FROM ai_plan_catalog_features WHERE plan_code = 'ai_preview' AND catalog_version = 2`),
      await db.count(`SELECT COUNT(*)::text AS count FROM ai_plan_catalog_meters WHERE plan_code = 'ai_preview' AND catalog_version = 2`),
    ],
    applied: ["1", "4", "4"],
    rolledBack: ["0", "0", "0"],
  },
};
