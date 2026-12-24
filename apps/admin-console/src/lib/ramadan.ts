/**
 * RTV-86: whether a run of days touches Ramadan, for a reminder only: the server's figures never
 * change with it. The Umm al-Qura calendar may differ from a local announcement by a day.
 */
const month = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura", {
  month: "numeric",
  timeZone: "UTC",
});

const DAY_MS = 86_400_000;
const RAMADAN = 9;

/** True when any of the `days` days from `fromMs` (included) is in Ramadan. */
export function touchesRamadan(fromMs: number, days: number): boolean {
  for (let i = 0; i < days; i += 1) {
    if (Number(month.format(fromMs + i * DAY_MS)) === RAMADAN) return true;
  }
  return false;
}

/**
 * The reminder to show: the coming days hold Ramadan and the sales period did not (`ahead`), or the
 * sales period did and the coming days do not (`after`); null when both or neither do.
 */
export function ramadanReminder(
  windowFrom: string,
  windowDays: number,
  nowMs: number,
  horizonDays: number,
): "ahead" | "after" | null {
  const past = touchesRamadan(Date.parse(`${windowFrom}T12:00:00Z`), windowDays);
  const coming = touchesRamadan(nowMs, horizonDays);
  if (past === coming) return null;
  return coming ? "ahead" : "after";
}
