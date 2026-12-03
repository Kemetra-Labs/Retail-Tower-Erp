/** 0149_ai_preview_catalog (RT-1641): [the ai_preview@1 version, its feature, its meter]. */
import type { MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0149_ai_preview_catalog",
  probe: {
    measure: async (db) => [
      await db.count(`SELECT COUNT(*)::text AS count FROM ai_plan_catalog WHERE plan_code = 'ai_preview'`),
      await db.count(`SELECT COUNT(*)::text AS count FROM ai_plan_catalog_features WHERE plan_code = 'ai_preview'`),
      await db.count(`SELECT COUNT(*)::text AS count FROM ai_plan_catalog_meters WHERE plan_code = 'ai_preview'`),
    ],
    applied: ["1", "1", "1"],
    rolledBack: ["0", "0", "0"],
  },
};
