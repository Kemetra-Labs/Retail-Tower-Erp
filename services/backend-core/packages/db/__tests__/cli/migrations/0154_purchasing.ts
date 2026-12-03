/**
 * 0154_purchasing (RT-1691, W10 I-10b): the ten purchasing tables (the purchase posting switch, suppliers, goods
 * receipts and their lines, supplier invoices and their lines, supplier payments and their allocations, returns to a
 * supplier and their lines) and their 30 policies (3 each: SELECT, INSERT, UPDATE).
 */
import { countPolicies, countTables, type MigrationEntry } from "../migration-probes";

const TABLES = [
  "tenant_purchasing_settings",
  "suppliers",
  "goods_receipts",
  "goods_receipt_lines",
  "supplier_invoices",
  "supplier_invoice_lines",
  "supplier_payments",
  "supplier_payment_allocations",
  "supplier_returns",
  "supplier_return_lines",
];

export const MIGRATION: MigrationEntry = {
  id: "0154_purchasing",
  probe: {
    measure: async (db) => [await countTables(db, TABLES), await countPolicies(db, TABLES)],
    applied: ["10", "30"],
    rolledBack: ["0", "0"],
  },
};
