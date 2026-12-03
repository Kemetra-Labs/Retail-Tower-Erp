/**
 * RT-1699 (0152): the cashier AI operator session table (RT-1645 slice b). No runtime uses it yet, so the domain role
 * needs no grant here: the slice d runtime PR adds its deploy script and `domainRequired` (SELECT, INSERT, UPDATE). The
 * auth lookup role has BYPASSRLS, so any grant would expose every tenant's session token hashes.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

export const GRANTS: GrantFragment = {
  deployScripts: [],
  domainRequired: [],
  lookupForbidden: [["ai_operator_sessions", ALL_TABLE_PRIVILEGES]],
  lookupAllowed: [],
};
