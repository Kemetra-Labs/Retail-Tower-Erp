/** 0155_purchase_posting_unique_idx (RT-1691): [the one valid partial unique index of erpnext_posting_status on (tenant_id, external_id) over the four purchase kinds, built CONCURRENTLY]. */
import { countValidIndexes, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0155_purchase_posting_unique_idx",
  probe: {
    measure: async (db) => [await countValidIndexes(db, ["UQ_idx_erpnext_posting_status_purchase"])],
    applied: ["1"],
    rolledBack: ["0"],
  },
};
