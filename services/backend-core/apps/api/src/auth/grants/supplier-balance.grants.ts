/**
 * RTV-42 (0165): supplier balances read from ERPNext, posting waits and the supplier credit a payment uses. A balance
 * request is opened, pulled and closed (UPDATE) and pruned a week later (DELETE); its documents and supplier totals are
 * replaced whole by the next reading (DELETE and INSERT, never UPDATE). Waits and payment credits are append-only.
 * Never TRUNCATE (it is not subject to row security). The auth lookup role has BYPASSRLS, so any grant would expose
 * every tenant's rows.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

export const GRANTS: GrantFragment = {
  deployScripts: ["supplier-balance-domain-grants.sql"],
  domainRequired: [
    ["erpnext_supplier_balance_requests", "SELECT"],
    ["erpnext_supplier_balance_requests", "INSERT"],
    ["erpnext_supplier_balance_requests", "UPDATE"],
    ["erpnext_supplier_balance_requests", "DELETE"],
    ["erpnext_supplier_balance_documents", "SELECT"],
    ["erpnext_supplier_balance_documents", "INSERT"],
    ["erpnext_supplier_balance_documents", "DELETE"],
    ["erpnext_supplier_balance_totals", "SELECT"],
    ["erpnext_supplier_balance_totals", "INSERT"],
    ["erpnext_supplier_balance_totals", "DELETE"],
    ["erpnext_posting_waits", "SELECT"],
    ["erpnext_posting_waits", "INSERT"],
    ["supplier_payment_credits", "SELECT"],
    ["supplier_payment_credits", "INSERT"],
  ],
  lookupForbidden: [
    ["erpnext_supplier_balance_requests", ALL_TABLE_PRIVILEGES],
    ["erpnext_supplier_balance_documents", ALL_TABLE_PRIVILEGES],
    ["erpnext_supplier_balance_totals", ALL_TABLE_PRIVILEGES],
    ["erpnext_posting_waits", ALL_TABLE_PRIVILEGES],
    ["supplier_payment_credits", ALL_TABLE_PRIVILEGES],
  ],
  lookupAllowed: [],
};
