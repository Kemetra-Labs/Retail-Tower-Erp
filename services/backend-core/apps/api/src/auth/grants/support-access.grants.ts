/**
 * RTV-58 (0170): support access grants. Nothing here is required at boot, on
 * purpose: a missing support permission must never stop the API. Its script
 * (support-access-domain-grants.sql) is run by hand and carries no deploy marker.
 * The auth lookup role has BYPASSRLS, so it must hold nothing on the table.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

export const GRANTS: GrantFragment = {
  deployScripts: [],
  domainRequired: [],
  lookupForbidden: [["support_access_grants", ALL_TABLE_PRIVILEGES]],
  lookupAllowed: [],
};
