/**
 * RTV-147 (0192): giving products their ERPNext Items. The setting and the product states are written and changed; a
 * request is opened and closed (UPDATE) and an old look is pruned (DELETE). Never TRUNCATE (it is not subject to row
 * security). The auth lookup role has BYPASSRLS, so any grant would expose every tenant's rows.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

export const GRANTS: GrantFragment = {
  deployScripts: ["item-setup-domain-grants.sql"],
  domainRequired: [
    ["erpnext_item_setup_settings", "SELECT"],
    ["erpnext_item_setup_settings", "INSERT"],
    ["erpnext_item_setup_settings", "UPDATE"],
    ["erpnext_item_setup_requests", "SELECT"],
    ["erpnext_item_setup_requests", "INSERT"],
    ["erpnext_item_setup_requests", "UPDATE"],
    ["erpnext_item_setup_requests", "DELETE"],
    ["erpnext_item_setup_products", "SELECT"],
    ["erpnext_item_setup_products", "INSERT"],
    ["erpnext_item_setup_products", "UPDATE"],
  ],
  lookupForbidden: [
    ["erpnext_item_setup_settings", ALL_TABLE_PRIVILEGES],
    ["erpnext_item_setup_requests", ALL_TABLE_PRIVILEGES],
    ["erpnext_item_setup_products", ALL_TABLE_PRIVILEGES],
  ],
  lookupAllowed: [],
};
