/**
 * RTV-87: what ERPNext last said about the books, judged for the start date. The answer comes with the supplier balance
 * reading (`erpnext-connector/supplier-balance-feed.yaml` 1.1.0-draft).
 *
 * A problem holds whatever its age, so it also stops a move; a good answer counts only while it is recent, so a first
 * date needs a new one and a Connector that is down does not stop a move.
 */
import { latestErpBooksReport, type ErpBooksReport } from "../erp-sync";
import type { BooksStartErpFacts, BooksStartErpReader } from "./books-start.settings";

export function judgeErpBooks(report: ErpBooksReport | null, date: string | null): BooksStartErpFacts {
  if (report === null) return { history: "unknown", fiscalYear: "unknown" };
  // ISO days, so text order is date order; both ends belong to the year.
  const covered = date !== null && report.fiscalYears.some((y) => y.startDate <= date && date <= y.endDate);
  return {
    history: report.history === "present" ? "present" : report.fresh ? "none" : "unknown",
    fiscalYear: date === null ? "unknown" : !covered ? "missing" : report.fresh ? "exists" : "unknown",
  };
}

export const ERP_BOOKS_READER: BooksStartErpReader = {
  read: async (client, tenantId, date) => judgeErpBooks(await latestErpBooksReport(client, tenantId), date),
};
