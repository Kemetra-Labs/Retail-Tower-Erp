/**
 * RTV-87: what ERPNext last said about the books, judged for the start date and (RTV-92) the opening submit. The answer
 * comes with the supplier balance reading (`erpnext-connector/supplier-balance-feed.yaml` 1.3.0-draft).
 *
 * A problem holds whatever its age, so it also stops a move; a good answer counts only while it is recent, so a first
 * date needs a new one and a Connector that is down does not stop a move.
 */
import { latestErpBooksReport, type ErpBooksReport } from "../erp-sync";
import type { BooksStartErpFacts, BooksStartErpReader } from "./books-start.settings";

export function judgeErpBooks(report: ErpBooksReport | null, days: readonly string[]): BooksStartErpFacts {
  if (report === null) {
    return { history: "unknown", fiscalYear: "unknown", uncoveredDays: [], immutableLedger: null, emptyBooksCheck: null };
  }
  // ISO days, so text order is date order; both ends belong to the year.
  const uncoveredDays = days.filter((day) => !report.fiscalYears.some((y) => y.startDate <= day && day <= y.endDate));
  return {
    history: report.history === "present" ? "present" : report.fresh ? "none" : "unknown",
    fiscalYear: uncoveredDays.length > 0 ? "missing" : report.fresh && days.length > 0 ? "exists" : "unknown",
    uncoveredDays,
    immutableLedger: report.immutableLedger,
    emptyBooksCheck: report.emptyBooksCheck === true,
  };
}

export const ERP_BOOKS_READER: BooksStartErpReader = {
  read: async (client, tenantId, days) => judgeErpBooks(await latestErpBooksReport(client, tenantId), days),
};
