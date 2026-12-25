/**
 * RTV-83 (0180): the morning summary email. The API reads and writes a member's own choice; the worker
 * reads it and claims each day's delivery. Never DELETE or TRUNCATE. The auth lookup role has
 * BYPASSRLS, so any grant would expose every tenant's rows.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

const TABLES = ["morning_briefing_subscriptions", "morning_briefing_deliveries"] as const;

export const GRANTS: GrantFragment = {
  deployScripts: ["morning-briefing-domain-grants.sql"],
  domainRequired: TABLES.flatMap((t) => [
    [t, "SELECT"],
    [t, "INSERT"],
    [t, "UPDATE"],
  ]),
  lookupForbidden: TABLES.map((t) => [t, ALL_TABLE_PRIVILEGES]),
  lookupAllowed: [],
};
