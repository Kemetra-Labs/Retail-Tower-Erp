/**
 * RTV-46 (0175): what a waiting supplier return or short close asks for. Written once, so SELECT and INSERT only. The auth
 * lookup role has BYPASSRLS, so any grant would expose every tenant's rows.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

const TABLES = ["supplier_return_requests", "supplier_return_request_lines", "transfer_short_close_requests"] as const;

export const GRANTS: GrantFragment = {
  deployScripts: ["approval-request-kinds-domain-grants.sql"],
  domainRequired: TABLES.flatMap((t) => [
    [t, "SELECT"],
    [t, "INSERT"],
  ] as const),
  lookupForbidden: TABLES.map((t) => [t, ALL_TABLE_PRIVILEGES] as const),
  lookupAllowed: [],
};
