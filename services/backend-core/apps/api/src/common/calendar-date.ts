/**
 * A `YYYY-MM-DD` calendar date check in UTC date arithmetic, so `2026-02-30` is refused before any database read and
 * never reaches Postgres as a 22008. Moved from `catalog/sales/history/sale-history.query.ts` (RT-539) unchanged
 * (RT-1463): the sale history and the lost-demand queries both use it.
 */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Epoch ms of a `YYYY-MM-DD` that names a real calendar day (year >= 1), else NaN. */
export function calendarDayMs(value: string): number {
  if (!DATE_RE.test(value) || value.startsWith("0000")) return Number.NaN;
  const ms = Date.parse(`${value}T00:00:00Z`);
  // Date.parse rolls an out-of-range day over ("02-30" -> "03-02").
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) return Number.NaN;
  return ms;
}

export function isCalendarDate(value: string): boolean {
  return !Number.isNaN(calendarDayMs(value));
}
