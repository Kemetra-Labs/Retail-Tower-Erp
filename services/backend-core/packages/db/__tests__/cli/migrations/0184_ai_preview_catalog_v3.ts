/** 0184_ai_preview_catalog_v3 (RTV-74): [the ai_preview@3 version, its features, its meters]. */
import type { MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0184_ai_preview_catalog_v3",
  probe: {
    measure: async (db) => [
      await db.count(`SELECT COUNT(*)::text AS count FROM ai_plan_catalog WHERE plan_code = 'ai_preview' AND catalog_version = 3`),
      await db.count(`SELECT COUNT(*)::text AS count FROM ai_plan_catalog_features WHERE plan_code = 'ai_preview' AND catalog_version = 3`),
      await db.count(`SELECT COUNT(*)::text AS count FROM ai_plan_catalog_meters WHERE plan_code = 'ai_preview' AND catalog_version = 3`),
    ],
    applied: ["1", "5", "5"],
    rolledBack: ["0", "0", "0"],
  },
};
