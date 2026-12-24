/**
 * RTV-42: what the Console says about an amount owed to a supplier. ERPNext owns the balance; the
 * Backend serves its latest reading (`balance` on an invoice, `BalanceReading` for its age). Pure:
 * no client, no React, and no amount is computed here.
 */
import type { MessageKey } from "@/i18n";
import type {
  BalanceReading,
  InvoiceBalance,
  PaymentRefusalDetails,
  ReturnReference,
  SupplierInvoice,
} from "./purchasing-queries";
import { isPositive } from "./purchasingLogic";

/** A new reading is asked for when the last one is older than this (contract: one minute). */
const ASK_AFTER_MS = 60_000;

/** Whether ERPNext's figure decides what is owed: not for one recorded before the books started. */
export const isReadFromErpnext = (inv: Pick<SupplierInvoice, "balance">): boolean =>
  Boolean(inv.balance && inv.balance.state !== "before_books_start");

/** What is owed, or null when nobody knows yet. An older server sends no `balance`. */
export const owedOf = (
  inv: Pick<SupplierInvoice, "balance" | "outstandingAmount">,
): string | null => (inv.balance ? inv.balance.owedAmount : inv.outstandingAmount);

const STATE_HOLD: Partial<Record<InvoiceBalance["state"], MessageKey>> = {
  updating: "purchasing.hold.updating",
  not_read: "purchasing.hold.not_read",
  refused: "purchasing.hold.refused",
  cancelled: "purchasing.hold.cancelled",
  nothing_owed: "purchasing.hold.nothing_owed",
};

/** ERPNext refused the return: waiting does not help, support has to act. */
export const isRefused = (r: Pick<ReturnReference, "postingStatus">): boolean =>
  r.postingStatus === "rejected";

/** Why an invoice cannot be paid now; undefined when it can. */
export function payHold(inv: Pick<SupplierInvoice, "balance">): MessageKey | undefined {
  const b = inv.balance;
  if (!b) return undefined;
  const byState = STATE_HOLD[b.state];
  if (byState) return byState;
  if (b.blockingReturns.some(isRefused)) return "purchasing.hold.returnsRefused";
  if (b.blockingReturns.length > 0) return "purchasing.hold.returns";
  if (isPositive(b.availableAmount)) return undefined;
  if (b.state === "owed") return "purchasing.hold.nothingLeft";
  if (b.owedAmount === null) return "purchasing.hold.vat";
  return isPositive(b.owedAmount) ? "purchasing.hold.beforeBooks" : "purchasing.hold.nothing_owed";
}

/** Whether a newer reading may make the invoice payable: a screen showing one keeps asking. */
export function awaitsReading({ balance: b }: Pick<SupplierInvoice, "balance">): boolean {
  if (!b) return false;
  if (b.state === "updating" || b.state === "not_read") return true;
  return b.blockingReturns.length > 0 && !b.blockingReturns.some(isRefused);
}

export const READING_PROBLEM: Record<NonNullable<BalanceReading["problem"]>, MessageKey> = {
  never_read: "purchasing.reading.never_read",
  too_old: "purchasing.reading.too_old",
  reading_in_progress: "purchasing.reading.reading_in_progress",
  connector_offline: "purchasing.reading.connector_offline",
  result_too_large: "purchasing.reading.result_too_large",
  read_failed: "purchasing.reading.read_failed",
};

/** Whether opening a screen should ask ERPNext again: nothing awaited, and no recent reading. */
export function shouldAsk(reading: BalanceReading, now: number): boolean {
  if (reading.requestedAt) return false;
  return !reading.readingAt || now - Date.parse(reading.readingAt) > ASK_AFTER_MS;
}

/** `error.details` of a refused payment, read defensively: anything else is no details. */
export function refusalDetailsOf(details: unknown): PaymentRefusalDetails {
  return typeof details === "object" && details !== null ? (details as PaymentRefusalDetails) : {};
}
