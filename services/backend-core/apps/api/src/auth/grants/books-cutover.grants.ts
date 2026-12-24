/**
 * RT-1702 (0158), RTV-81 (0175): the books cutover batches, their frozen parts and the books start dates. Append-only: a batch is never edited or deleted (a
 * failed batch is replaced by a new one, a moved start date is a new row), so the domain role holds SELECT and INSERT only. The opening posting rows ride
 * on `erpnext_posting_status`'s existing grants. The auth lookup role has BYPASSRLS, so any grant would expose every
 * tenant's opening balances.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

const BATCHES = "books_cutover_batches";
const PARTS = "books_cutover_parts";
const STARTS = "books_start_dates";

export const GRANTS: GrantFragment = {
  deployScripts: ["books-cutover-domain-grants.sql"],
  domainRequired: [
    [BATCHES, "SELECT"],
    [BATCHES, "INSERT"],
    [PARTS, "SELECT"],
    [PARTS, "INSERT"],
    [STARTS, "SELECT"],
    [STARTS, "INSERT"],
  ],
  lookupForbidden: [
    [BATCHES, ALL_TABLE_PRIVILEGES],
    [PARTS, ALL_TABLE_PRIVILEGES],
    [STARTS, ALL_TABLE_PRIVILEGES],
  ],
  lookupAllowed: [],
};
