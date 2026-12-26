/**
 * RTV-166 (0200): the store receipt detail revisions. Append-only, so the domain role holds SELECT and INSERT only.
 * The auth lookup role has BYPASSRLS, so any grant would expose every tenant's rows.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

const TABLE = "store_receipt_detail_revisions";

export const GRANTS: GrantFragment = {
  deployScripts: ["store-receipt-details-domain-grants.sql"],
  domainRequired: [
    [TABLE, "SELECT"],
    [TABLE, "INSERT"],
  ],
  lookupForbidden: [[TABLE, ALL_TABLE_PRIVILEGES]],
  lookupAllowed: [],
};
