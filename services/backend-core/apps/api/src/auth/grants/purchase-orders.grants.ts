/**
 * RTV-59 (0168): purchase orders. An order's status and its lines' received quantity change after the insert, so both
 * tables hold SELECT, INSERT and UPDATE. Never DELETE or TRUNCATE (TRUNCATE is not subject to row security). The auth
 * lookup role has BYPASSRLS, so any grant would expose every tenant's rows.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

export const GRANTS: GrantFragment = {
  deployScripts: ["purchase-orders-domain-grants.sql"],
  domainRequired: [
    ["purchase_orders", "SELECT"],
    ["purchase_orders", "INSERT"],
    ["purchase_orders", "UPDATE"],
    ["purchase_order_lines", "SELECT"],
    ["purchase_order_lines", "INSERT"],
    ["purchase_order_lines", "UPDATE"],
  ],
  lookupForbidden: [
    ["purchase_orders", ALL_TABLE_PRIVILEGES],
    ["purchase_order_lines", ALL_TABLE_PRIVILEGES],
  ],
  lookupAllowed: [],
};
