/** 0175_auth_tokens_connector_renewal_marker (RTV-119): [the shape CHECK that admits 'connector.renew', the 0139 CHECK it replaces]. */
import { countConstraints, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0175_auth_tokens_connector_renewal_marker",
  probe: {
    measure: async (db) => [
      await countConstraints(db, ["auth_tokens_pending_credential_shape"]),
      await countConstraints(db, ["auth_tokens_pending_rotation_shape"]),
    ],
    applied: ["1", "0"],
    rolledBack: ["0", "1"],
  },
};
