/** 0174_morning_briefing_email (RTV-83): [the two tables, their row-level policies]. */
import type { MigrationEntry } from "../migration-probes";

const TABLES = `('morning_briefing_subscriptions', 'morning_briefing_deliveries')`;

export const MIGRATION: MigrationEntry = {
  id: "0174_morning_briefing_email",
  probe: {
    measure: async (db) => [
      await db.count(`SELECT COUNT(*)::text AS count FROM pg_class WHERE relkind = 'r' AND relname IN ${TABLES}`),
      await db.count(`SELECT COUNT(*)::text AS count FROM pg_policies WHERE tablename IN ${TABLES}`),
    ],
    applied: ["2", "6"],
    rolledBack: ["0", "0"],
  },
};
