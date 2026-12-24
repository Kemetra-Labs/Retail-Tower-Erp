/** 0140_auth_tokens_current_connector_credential_idx (RT-1362 S2): [the one valid partial unique index of auth_tokens on connector_registration_id over unrevoked connector credentials with no pending marker, built CONCURRENTLY; RTV-119 rebuilds it under another name in 0177 and drops this one in 0179]. */
import { hasValidIndex, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0140_auth_tokens_current_connector_credential_idx",
  probe: {
    measure: async (db) => [await hasValidIndex(db, ["uq_auth_tokens_current_connector_credential", "uq_auth_tokens_connector_credential_current"])],
    applied: ["1"],
    rolledBack: ["0"],
  },
};
