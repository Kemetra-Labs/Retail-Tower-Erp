/** 0177_auth_tokens_connector_credential_pending_idx (RTV-119): [the one valid partial unique index over the pending connector credential of a registration, built CONCURRENTLY]. */
import { countValidIndexes, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0177_auth_tokens_connector_credential_pending_idx",
  probe: {
    measure: async (db) => [await countValidIndexes(db, ["uq_auth_tokens_connector_credential_pending"])],
    applied: ["1"],
    rolledBack: ["0"],
  },
};
