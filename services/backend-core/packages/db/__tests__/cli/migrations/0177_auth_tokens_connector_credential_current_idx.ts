/** 0177_auth_tokens_connector_credential_current_idx (RTV-119): [the one valid partial unique index over the current connector credential of a registration, built CONCURRENTLY]. */
import { countValidIndexes, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0177_auth_tokens_connector_credential_current_idx",
  probe: {
    measure: async (db) => [await countValidIndexes(db, ["uq_auth_tokens_connector_credential_current"])],
    applied: ["1"],
    rolledBack: ["0"],
  },
};
