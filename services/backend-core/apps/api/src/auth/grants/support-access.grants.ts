/**
 * RTV-58 (0170, 0172, 0174, 0175): support access grants, notices, owner recoveries and owner invitation marks. Nothing here is required at boot, on
 * purpose: a missing support permission must never stop the API. Its script
 * (support-access-domain-grants.sql) is run by hand and carries no deploy marker.
 * The auth lookup role has BYPASSRLS, so it must hold nothing on any of them.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

export const GRANTS: GrantFragment = {
  deployScripts: [],
  domainRequired: [],
  lookupForbidden: [
    ["support_access_grants", ALL_TABLE_PRIVILEGES],
    ["support_access_notices", ALL_TABLE_PRIVILEGES],
    ["support_owner_recoveries", ALL_TABLE_PRIVILEGES],
    ["support_owner_invitations", ALL_TABLE_PRIVILEGES],
  ],
  lookupAllowed: [],
};
