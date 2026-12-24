/**
 * RTV-28 (0167): write-off requests, their lines and confirmed overlaps, and the evidence of every write-off. All are
 * read and inserted; the only UPDATE is column-level (the RT-1249 mechanism): the decision on a request. A stock count
 * is read here for the first time, to tell whether one came after a request. Never DELETE or TRUNCATE. The auth lookup
 * role has BYPASSRLS, so any grant would expose every tenant's rows; `stock_counts` is already forbidden in the baseline.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

const TABLES = [
  "write_off_requests",
  "write_off_request_lines",
  "write_off_request_overlaps",
  "write_off_records",
] as const;

const DECISION_COLUMNS = ["state", "decided_by", "decided_at", "decision_reason"] as const;

export const GRANTS: GrantFragment = {
  deployScripts: ["write-off-approvals-domain-grants.sql"],
  domainRequired: [...TABLES, "stock_counts"].flatMap((t) => [
    [t, "SELECT"],
    [t, "INSERT"],
  ]),
  domainRequiredColumns: DECISION_COLUMNS.map((c) => ["write_off_requests", c, "UPDATE"] as const),
  lookupForbidden: TABLES.map((t) => [t, ALL_TABLE_PRIVILEGES]),
  lookupAllowed: [],
};
