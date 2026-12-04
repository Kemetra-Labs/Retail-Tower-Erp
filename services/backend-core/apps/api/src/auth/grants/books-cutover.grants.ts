/**
 * RT-1702 (0158): the books cutover batches and their frozen parts. Append-only: a batch is never edited or deleted (a
 * failed batch is replaced by a new one), so the domain role holds SELECT and INSERT only. The opening posting rows ride
 * on `erpnext_posting_status`'s existing grants. The auth lookup role has BYPASSRLS, so any grant would expose every
 * tenant's opening balances.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

const BATCHES = "books_cutover_batches";
const PARTS = "books_cutover_parts";

export const GRANTS: GrantFragment = {
  deployScripts: ["books-cutover-domain-grants.sql"],
  domainRequired: [
    [BATCHES, "SELECT"],
    [BATCHES, "INSERT"],
    [PARTS, "SELECT"],
    [PARTS, "INSERT"],
  ],
  lookupForbidden: [
    [BATCHES, ALL_TABLE_PRIVILEGES],
    [PARTS, ALL_TABLE_PRIVILEGES],
  ],
  lookupAllowed: [],
};
