/**
 * RTV-32 (0197): the tenant's write-off posting switch (one row changed in place) and the frozen postings (append-only).
 * Never DELETE or TRUNCATE. The auth lookup role has BYPASSRLS, so any grant would expose every tenant's row.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

const SETTINGS = "tenant_write_off_posting_settings";
const POSTINGS = "write_off_postings";

export const GRANTS: GrantFragment = {
  deployScripts: ["write-off-posting-domain-grants.sql"],
  domainRequired: [
    [SETTINGS, "SELECT"],
    [SETTINGS, "INSERT"],
    [SETTINGS, "UPDATE"],
    [POSTINGS, "SELECT"],
    [POSTINGS, "INSERT"],
  ],
  lookupForbidden: [
    [SETTINGS, ALL_TABLE_PRIVILEGES],
    [POSTINGS, ALL_TABLE_PRIVILEGES],
  ],
  lookupAllowed: [],
};
