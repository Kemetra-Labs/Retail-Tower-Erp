/**
 * RT-1694 (0156): the tenant VAT setting revisions. Append-only: a revision is never edited or deleted (turning the
 * switch back is a new revision), so the domain role holds SELECT and INSERT only. The VAT columns of
 * `erp_provisioning_request` ride on that table's existing grants (erp-provisioning.grants.ts). The auth lookup role
 * has BYPASSRLS, so any grant would expose every tenant's revisions.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

const TABLE = "tenant_vat_setting_revisions";

export const GRANTS: GrantFragment = {
  deployScripts: ["tenant-vat-setting-domain-grants.sql"],
  domainRequired: [
    [TABLE, "SELECT"],
    [TABLE, "INSERT"],
  ],
  lookupForbidden: [[TABLE, ALL_TABLE_PRIVILEGES]],
  lookupAllowed: [],
};
