/**
 * RTV-127 pure helpers for the purchases from before the books start
 * (`consoleGetOlderPurchases`). No React, no fetch. The opening carries them
 * as they are, so they are added to the batch here and never typed into a file.
 */
import type { OlderPurchases } from "@/lib/books-cutover-queries";
import type { OpeningInvoice } from "./cutoverCsv";

/** Whether there is anything from before the start to carry. */
export function hasOlder(older: OlderPurchases): boolean {
  return older.invoices.length > 0 || hasUnbilled(older);
}

export function hasUnbilled(older: OlderPurchases): boolean {
  return !/^0+(\.0+)?$/.test(older.receivedNotBilled);
}

/** Each older unpaid invoice as the payable that names it. */
export function olderPayables(older: OlderPurchases): OpeningInvoice[] {
  return older.invoices.map((i) => ({
    partyId: i.supplierId,
    legacyInvoiceNumber: i.supplierInvoiceNumber,
    postingDate: i.invoiceDate,
    dueDate: i.dueDate,
    outstandingAmount: i.outstandingAmount,
    purchaseInvoiceId: i.invoiceId,
  }));
}

/** Invoice numbers of the payables file that repeat one added here: sending both counts it twice. */
export function repeatedInFile(
  older: OlderPurchases,
  file: readonly OpeningInvoice[],
): readonly string[] {
  const key = (party: string, number: string) => `${party.toLowerCase()}\n${number.trim()}`;
  const added = new Set(older.invoices.map((i) => key(i.supplierId, i.supplierInvoiceNumber)));
  return file
    .filter((row) => added.has(key(row.partyId, row.legacyInvoiceNumber)))
    .map((row) => row.legacyInvoiceNumber);
}

/** What the owner confirms: these amounts, not only that there are some. */
export function olderKey(older: OlderPurchases): string {
  const rows = older.invoices.map((i) => `${i.invoiceId}|${i.outstandingAmount}`).sort();
  return [older.receivedNotBilled, ...rows].join("\n");
}
