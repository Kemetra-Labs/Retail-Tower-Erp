/** 0179_auth_tokens_connector_credential_old_idx_drop (RTV-119): [the 0021, 0140 and 0141 indexes, gone once applied]. */
import { countValidIndexes, type MigrationEntry } from "../migration-probes";

const REPLACED = [
  "uq_auth_tokens_active_connector_credential",
  "uq_auth_tokens_current_connector_credential",
  "uq_auth_tokens_pending_connector_credential",
];

export const MIGRATION: MigrationEntry = {
  id: "0179_auth_tokens_connector_credential_old_idx_drop",
  probe: {
    measure: async (db) => [await countValidIndexes(db, REPLACED)],
    applied: ["0"],
    rolledBack: ["3"],
  },
};
