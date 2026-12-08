/**
 * 0156_tenant_vat_setting (RT-1694 slice 2): the tenant VAT setting revisions table and its 3 policies (tenant
 * SELECT, tenant INSERT, platform SELECT), plus the request table's VAT columns, kind and routing CHECKs.
 */
import { countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = ["tenant_vat_setting_revisions"];

export const MIGRATION: MigrationEntry = {
  id: "0156_tenant_vat_setting",
  probe: {
    measure: async (db) => [await countTables(db, TABLES), await countPolicies(db, TABLES)],
    applied: ["1", "3"],
    rolledBack: ["0", "0"],
  },
};
