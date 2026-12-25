/**
 * RTV-111 (0186): the tenant's drawer cash posting switch, one row changed in place: SELECT, INSERT and UPDATE. Never DELETE
 * or TRUNCATE (TRUNCATE is not subject to row security). The auth lookup role has BYPASSRLS, so any grant would expose
 * every tenant's row. The posting rows ride on `erpnext_posting_status`'s existing grants.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

const SETTINGS = "tenant_drawer_cash_settings";

export const GRANTS: GrantFragment = {
  deployScripts: ["drawer-cash-domain-grants.sql"],
  domainRequired: [
    [SETTINGS, "SELECT"],
    [SETTINGS, "INSERT"],
    [SETTINGS, "UPDATE"],
  ],
  lookupForbidden: [[SETTINGS, ALL_TABLE_PRIVILEGES]],
  lookupAllowed: [],
};
