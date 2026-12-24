/**
 * RTV-92 pure helpers for what a books start date means for the opening
 * (`BooksCutover.wait`, `console-books-cutover.openapi.yaml` 1.5.0-draft). No
 * React, no fetch. Backend-Core judges every condition; these helpers only turn
 * its answers into catalog message keys. A server older than 1.5.0-draft sends
 * no `wait`, and a tenant without a start date has `null`: both show nothing.
 */
import type { MessageKey } from "@/i18n";
import { errorBodyOf } from "@/lib/backend-envelope";
import type {
  BooksCutover,
  BooksOpeningWait,
  OpeningPreconditionDetails,
  OpeningUnmetCode,
} from "@/lib/books-cutover-queries";

/** `wait` is required in the generated type, but an older server omits it. */
export function waitOf(cutover: BooksCutover): BooksOpeningWait | null {
  const wait: BooksOpeningWait | null | undefined = cutover.wait;
  return wait ?? null;
}

/** Whether the server can offer every refused part again: it came with `wait`. */
export function canOfferAll(cutover: BooksCutover): boolean {
  const wait: BooksOpeningWait | null | undefined = cutover.wait;
  return wait !== undefined;
}

const UNMET_KEYS: Record<OpeningUnmetCode, MessageKey> = {
  start_day_not_begun: "booksCutover.unmet.startDayNotBegun",
  store_unmapped: "booksCutover.unmet.storeUnmapped",
  store_time_zone_differs: "booksCutover.unmet.storeTimeZoneDiffers",
  connector_not_single: "booksCutover.unmet.connectorNotSingle",
  opening_kinds_not_accepted: "booksCutover.unmet.openingKindsNotAccepted",
  connector_update_needed: "booksCutover.unmet.connectorUpdateNeeded",
  erp_history_unknown: "booksCutover.unmet.erpHistoryUnknown",
  erp_history_exists: "booksCutover.unmet.erpHistoryExists",
  fiscal_year_unknown: "booksCutover.unmet.fiscalYearUnknown",
  fiscal_year_missing: "booksCutover.unmet.fiscalYearMissing",
  sale_effects_on: "booksCutover.unmet.saleEffectsOn",
  tracked_selling_on: "booksCutover.unmet.trackedSellingOn",
  purchases_before_start: "booksCutover.unmet.purchasesBeforeStart",
  transfers_on_the_way: "booksCutover.unmet.transfersOnTheWay",
};

/** What is missing and what to do, in plain words. A code this Console does not know still counts. */
export function unmetKey(code: string): MessageKey {
  return Object.hasOwn(UNMET_KEYS, code)
    ? UNMET_KEYS[code as OpeningUnmetCode]
    : "booksCutover.unmet.other";
}

/** Whole days from the start day to today; 0 on the start day and before it. */
export function daysSinceStart(startDate: string, today: string): number {
  const days =
    (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000;
  return Number.isFinite(days) ? Math.max(0, Math.round(days)) : 0;
}

/** The Transfers the owner confirmed, of those the server lists now. */
export function countedOf(
  wait: BooksOpeningWait | null,
  confirmed: ReadonlySet<string>,
): readonly string[] {
  return (wait?.transfersOnTheWay ?? []).map((t) => t.transferId).filter((id) => confirmed.has(id));
}

/** `error.details` of `opening_preconditions_unmet`; undefined when it is not the contract's shape. */
export function preconditionDetailsOf(error: unknown): OpeningPreconditionDetails | undefined {
  const details = (errorBodyOf(error) as { details?: unknown } | undefined)?.details;
  if (typeof details !== "object" || details === null) return undefined;
  const d = details as Partial<OpeningPreconditionDetails>;
  const lists = [d.unmet, d.fiscalYearMissingDays, d.transfersOnTheWay, d.shortStock];
  return lists.every(Array.isArray) ? (d as OpeningPreconditionDetails) : undefined;
}
