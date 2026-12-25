/** 0188_drawer_cash_posting_unique_idx (RTV-111): [the one valid partial unique index of erpnext_posting_status on (tenant_id, external_id) over the kind `drawer_cash`, built CONCURRENTLY]. */
import { countValidIndexes, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0188_drawer_cash_posting_unique_idx",
  probe: {
    measure: async (db) => [await countValidIndexes(db, ["UQ_idx_erpnext_posting_status_drawer_cash"])],
    applied: ["1"],
    rolledBack: ["0"],
  },
};
