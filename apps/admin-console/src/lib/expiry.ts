/**
 * Pure expiry rules shared by the classic Recalls & holds screen and VNext Stock (RTV-143; moved
 * from `tracking/trackingLogic.ts`, which re-exports `daysUntilExpiry`).
 */
import type {
  ExpiredSellableFinding,
  ExpiringLotFinding,
  SafetyFinding,
} from "@/lib/tracking-queries";

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function utcDay(value: string): number | null {
  const match = ISO_DATE.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const ms = Date.UTC(year, month - 1, day);
  const date = new Date(ms);
  // Refuse a date that rolls over (2026-02-30), so a bad value is Unknown, never a count.
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return ms / 86_400_000;
}

/**
 * Whole days from the store's business date (the date the server judged the
 * lot at) to the lot's expiry date: 0 on the expiry day. Null when either date
 * is missing or not a calendar date, so the cell says Unknown, never a number.
 * Computed from the finding itself, never from this browser's clock.
 */
export function daysUntilExpiry(
  expiryDate: string | null | undefined,
  storeBusinessDate: string | null | undefined,
): number | null {
  if (!expiryDate || !storeBusinessDate) return null;
  const expiry = utcDay(expiryDate);
  const today = utcDay(storeBusinessDate);
  if (expiry === null || today === null) return null;
  return expiry - today;
}

export type DatedFinding = ExpiredSellableFinding | ExpiringLotFinding;

/** The expired lots, then the expiring ones, of one store or of all; the server's order within each. */
export function datedFindings(
  findings: readonly SafetyFinding[],
  storeId: string | null,
): DatedFinding[] {
  const of = (kind: DatedFinding["kind"]) =>
    findings.filter(
      (f): f is DatedFinding => f.kind === kind && (storeId === null || f.storeId === storeId),
    );
  return [...of("expired_lot_sellable"), ...of("expiring_lot")];
}
