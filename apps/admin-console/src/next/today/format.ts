import type { Locale } from "@/i18n";
import type { TodayCopy } from "./copy";

/**
 * RT-1721 display helpers for Today. Latin digits in both languages (owner decision 2026-12-05).
 * Amounts arrive as exact decimal strings; they are rounded and grouped with integer arithmetic,
 * never converted to a float.
 */
const INT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export const fmtInt = (n: number): string => INT.format(n);

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

function group(digits: string): string {
  const head = digits.length % 3 || 3;
  const parts = [digits.slice(0, head)];
  for (let i = head; i < digits.length; i += 3) parts.push(digits.slice(i, i + 3));
  return parts.join(",");
}

/** An exact decimal string rounded half up to `decimals` places and grouped: "1234.5" -> "1,235". */
export function fmtAmount(value: string, decimals = 0): string {
  const m = DECIMAL.exec(value.trim());
  if (!m) return value;
  const [, sign, whole, frac = ""] = m;
  const scaled = BigInt(whole + frac.padEnd(decimals + 1, "0").slice(0, decimals + 1));
  const rounded = (scaled + 5n) / 10n;
  const digits = rounded.toString().padStart(decimals + 1, "0");
  const int = decimals > 0 ? digits.slice(0, -decimals) : digits;
  const tail = decimals > 0 ? `.${digits.slice(-decimals)}` : "";
  const zero = /^0*$/.test(digits);
  return `${sign && !zero ? "-" : ""}${group(int)}${tail}`;
}

/** Wall-clock time, 24 hours, Latin digits ("13:42"). */
export function timeLabel(ms: number): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" }).format(
    new Date(ms),
  );
}

/** The weekday of a business date (`YYYY-MM-DD`), spelled in the locale. */
export function weekdayName(
  date: string,
  locale: Locale,
  style: "long" | "short" = "long",
): string {
  return new Intl.DateTimeFormat(locale === "ar" ? "ar-EG-u-nu-latn" : "en-GB", {
    weekday: style,
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
}

export const dayOfMonth = (date: string): number => Number(date.slice(8, 10));

/** A short date for the table alternative: "Thu 3 Dec" / «الخميس 3 ديسمبر». */
export function shortDate(date: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === "ar" ? "ar-EG-u-nu-latn" : "en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
}

/** A date in the viewer's zone (with `options`) followed by its clock time. */
function withTime(iso: string, locale: Locale, options: Intl.DateTimeFormatOptions): string {
  const ms = Date.parse(iso);
  const day = new Intl.DateTimeFormat(
    locale === "ar" ? "ar-EG-u-nu-latn" : "en-GB",
    options,
  ).format(new Date(ms));
  return `${day} ${timeLabel(ms)}`;
}

/** A close time as "Thu 3 Dec 01:30", date and clock both in the viewer's zone. */
export function dateTimeLabel(iso: string, locale: Locale): string {
  return withTime(iso, locale, { weekday: "short", day: "numeric", month: "short" });
}

/** A date and time with its year, for a record's history (a past year must not read as this one). */
export function dateTimeYearLabel(iso: string, locale: Locale): string {
  return withTime(iso, locale, { day: "numeric", month: "short", year: "numeric" });
}

/**
 * A short, stable label for a record whose name is unknown. Ids are time-ordered, so their first
 * characters are shared by records made close together; the last characters tell them apart.
 */
export const shortRef = (id: string): string => (id.length > 8 ? `…${id.slice(-6)}` : id);

/**
 * `shortRef`, widened until no other id in `all` ends the same way, so two unnamed stores in one
 * list never read alike. The full id is what actions use; this is only the label.
 */
export function distinctRef(id: string, all: readonly string[]): string {
  for (let len = 6; len < id.length; len += 1) {
    const tail = id.slice(-len);
    if (!all.some((o) => o !== id && o.endsWith(tail))) return id.length > 8 ? `…${tail}` : id;
  }
  return id;
}

/**
 * RT-1810: a store's name on Today. A store the list does not name (removed, or outside the list) is
 * said in words, never as a UUID tail; until the list is read it is "—". A listed store with no name
 * keeps its distinct short reference. `unlisted` numbers the unnamed stores of one render.
 */
export function storeNameOf(
  c: Pick<TodayCopy, "noFigure" | "unlistedStore">,
  id: string,
  names: ReadonlyMap<string, string>,
  state: "loading" | "error" | "ready",
  scopeStoreId: string | null,
  scopeStoreName: string | null,
  unlisted: Map<string, number> = new Map(),
): string {
  const listed = names.get(id) || (scopeStoreId === id ? scopeStoreName : null);
  if (listed) return listed;
  if (state !== "ready") return c.noFigure;
  if (names.has(id)) return distinctRef(id, [...names.keys()]);
  // Two stores the list does not name must stay apart: numbered in the order the page shows them.
  if (!unlisted.has(id)) unlisted.set(id, unlisted.size + 1);
  return `${c.unlistedStore} (${fmtInt(unlisted.get(id) ?? 1)})`;
}

/**
 * The store list is "ready" only once the full list was read. An id missing from a partial list
 * (still loading, or a failed read) is no proof the store is gone, so its name stays "—".
 */
export function rosterState(roster: {
  readonly isLoading: boolean;
  readonly isError?: boolean;
  readonly result?: { readonly kind: string } | undefined;
}): "loading" | "error" | "ready" {
  if (roster.isLoading) return "loading";
  // A failed refetch keeps the last rows; they cannot say a store is no longer listed.
  if (roster.isError) return "error";
  return roster.result?.kind === "rows" ? "ready" : "error";
}
