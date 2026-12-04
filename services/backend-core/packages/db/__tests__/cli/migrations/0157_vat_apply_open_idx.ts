/** 0157_vat_apply_open_idx (RT-1694 slice 2): [the one valid partial unique index of erp_provisioning_request on tenant_id over open tenant.vat.apply requests, built CONCURRENTLY]. */
import { countValidIndexes, type MigrationEntry } from "../migration-probes";

export const MIGRATION: MigrationEntry = {
  id: "0157_vat_apply_open_idx",
  probe: {
    measure: async (db) => [await countValidIndexes(db, ["uq_erp_provisioning_request_open_vat_apply"])],
    applied: ["1"],
    rolledBack: ["0"],
  },
};
