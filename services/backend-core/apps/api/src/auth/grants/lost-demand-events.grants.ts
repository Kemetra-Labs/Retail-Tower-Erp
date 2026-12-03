/**
 * RT-1695 (0151): the lost-demand record. The domain role inserts events (`posCaptureLostDemand`) and reads them
 * (the daily cap, the durable dedup and the Console summary): the RLS policies fence each tenant and store to its own
 * rows, the grants only open the door. Never UPDATE, DELETE or TRUNCATE (append-only, and TRUNCATE is not subject to
 * row security). The auth lookup role has BYPASSRLS, so any grant would expose every tenant's events.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

export const GRANTS: GrantFragment = {
  deployScripts: ["lost-demand-events-domain-grants.sql"],
  domainRequired: [
    ["lost_demand_events", "SELECT"],
    ["lost_demand_events", "INSERT"],
  ],
  lookupForbidden: [["lost_demand_events", ALL_TABLE_PRIVILEGES]],
  lookupAllowed: [],
};
