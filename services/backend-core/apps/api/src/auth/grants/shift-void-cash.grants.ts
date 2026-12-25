/**
 * RTV-101 (0185): closeShift records the cash of voided sales (the lines as
 * received and the voids they claim) and the admin shift-close reads show
 * them. Append-only (no UPDATE / DELETE policy); never UPDATE, DELETE or
 * TRUNCATE.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

export const GRANTS: GrantFragment = {
  deployScripts: ["shift-void-cash-domain-grants.sql"],
  domainRequired: [
    ["shift_void_claims", "SELECT"],
    ["shift_void_claims", "INSERT"],
    ["shift_void_lines", "SELECT"],
    ["shift_void_lines", "INSERT"],
  ],
  lookupForbidden: [
    ["shift_void_claims", ALL_TABLE_PRIVILEGES],
    ["shift_void_lines", ALL_TABLE_PRIVILEGES],
  ],
  lookupAllowed: [],
};
