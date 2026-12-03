/**
 * RT-1691 (0152): the purchasing domain (W10 I-10b). Documents are append-only facts, but their derived columns change
 * after the insert (a receipt's billing link, a line's returned quantity, an invoice's paid amount, and the frozen ERP
 * references and posting link written when the posting intent is created), so every table except the payment
 * allocations holds SELECT, INSERT and UPDATE. Never DELETE or TRUNCATE (TRUNCATE is not subject to row security). The
 * posting rows ride on `erpnext_posting_status` and the stock moves on `stock_movements`, whose grants are the
 * baseline's. The auth lookup role has BYPASSRLS, so any grant would expose every tenant's rows.
 */
import { ALL_TABLE_PRIVILEGES, type GrantFragment } from "../grant-fragment";

const MUTABLE = [
  "tenant_purchasing_settings",
  "suppliers",
  "goods_receipts",
  "goods_receipt_lines",
  "supplier_invoices",
  "supplier_invoice_lines",
  "supplier_payments",
  "supplier_returns",
  "supplier_return_lines",
] as const;
const APPEND_ONLY = ["supplier_payment_allocations"] as const;

export const GRANTS: GrantFragment = {
  deployScripts: ["purchasing-domain-grants.sql"],
  domainRequired: [
    ...MUTABLE.flatMap((t) => [
      [t, "SELECT"],
      [t, "INSERT"],
      [t, "UPDATE"],
    ] as const),
    ...APPEND_ONLY.flatMap((t) => [
      [t, "SELECT"],
      [t, "INSERT"],
    ] as const),
  ],
  lookupForbidden: [...MUTABLE, ...APPEND_ONLY].map((t) => [t, ALL_TABLE_PRIVILEGES] as const),
  lookupAllowed: [],
};
