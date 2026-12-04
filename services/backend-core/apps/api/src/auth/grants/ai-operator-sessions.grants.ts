/**
 * RT-1699 (0152) and RT-1700 (0156): the cashier AI operator session table (RT-1645 slices b and d). The domain role
 * mints sessions (INSERT), reads them for the mint idempotency and the per-call live check (SELECT), and ends or
 * re-issues them (UPDATE). The RLS policies fence each tenant to its own rows; the grants only open the door. Never
 * DELETE (rows are ended, never removed) or TRUNCATE (not subject to row security). The auth lookup role has
 * BYPASSRLS, so any grant would expose every tenant's session token hashes.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

export const GRANTS: GrantFragment = {
  deployScripts: ["ai-operator-sessions-domain-grants.sql"],
  domainRequired: [
    ["ai_operator_sessions", "SELECT"],
    ["ai_operator_sessions", "INSERT"],
    ["ai_operator_sessions", "UPDATE"],
  ],
  lookupForbidden: [["ai_operator_sessions", ALL_TABLE_PRIVILEGES]],
  lookupAllowed: [],
};
