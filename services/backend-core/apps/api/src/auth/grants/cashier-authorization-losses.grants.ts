/**
 * RT-1621 (0143): the cashier authorization-loss markers. The domain role
 * inserts them (`endAdmissionsForUser`, on a membership change) and reads them
 * (the quarantine repair's boundary check): the RLS policies fence each tenant
 * to its own rows, the grants only open the door. Never UPDATE, DELETE or
 * TRUNCATE (a marker is permanent, and TRUNCATE is not subject to row
 * security). The auth lookup role has BYPASSRLS, so any grant would expose
 * every tenant's markers.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

export const GRANTS: GrantFragment = {
  deployScripts: ["cashier-authorization-losses-domain-grants.sql"],
  domainRequired: [
    ["cashier_authorization_losses", "SELECT"],
    ["cashier_authorization_losses", "INSERT"],
  ],
  lookupForbidden: [["cashier_authorization_losses", ALL_TABLE_PRIVILEGES]],
  lookupAllowed: [],
};
