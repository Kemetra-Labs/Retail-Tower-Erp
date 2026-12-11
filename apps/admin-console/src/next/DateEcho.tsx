import { type Locale, useLocale } from "@/i18n";

const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/;

/**
 * RT-1803: a native date field draws its value in the browser's own order (mm/dd/yyyy on an
 * English-US browser), which an Egyptian reader can take for day-first. The chosen value is echoed
 * near the field in words, in the page language ("الجمعة، 11 ديسمبر 2026"), so the date read is the
 * date entered. The value is a wall-clock string ("YYYY-MM-DD" or "YYYY-MM-DDTHH:mm[:ss]"): it is
 * shown as written, never shifted by a time zone. A value that is not a real calendar date (a year
 * still being typed, 30 February, 25:99) echoes nothing.
 */
export function dateWords(value: string, locale: Locale): string | null {
  const m = WALL_CLOCK.exec(value);
  if (!m) return null;
  const [, ys, mos, ds, h, mi] = m;
  const [y, mo, d] = [Number(ys), Number(mos), Number(ds)];
  if (y < 1000) return null;
  if (h !== undefined && (Number(h) > 23 || Number(mi) > 59)) return null;
  const at = new Date(0);
  at.setUTCFullYear(y, mo - 1, d);
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d)
    return null;
  const day = new Intl.DateTimeFormat(locale === "ar" ? "ar-EG-u-nu-latn" : "en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(at);
  return h === undefined ? day : `${day} ${h}:${mi}`;
}

/**
 * The echo is a visual aid, not a live region: a screen reader already reads the native field's
 * value in its own words, and announcing every keystroke of a half-typed year would be noise.
 * `label` names the field when the echo does not sit right under it (a row of filters).
 */
export function DateEcho({
  value,
  label,
}: Readonly<{ value: string; label?: string }>): React.JSX.Element | null {
  const words = dateWords(value, useLocale());
  if (!words) return null;
  return (
    <p className="d-muted d-date-echo">
      {label ? `${label}: ` : null}
      <bdi className="d-tnum">{words}</bdi>
    </p>
  );
}

/** Both ends of a range, echoed on one full-width line under a row of filters. */
export function DateRangeEcho({
  from,
  to,
  fromLabel,
  toLabel,
}: Readonly<{
  from: string;
  to: string;
  fromLabel: string;
  toLabel: string;
}>): React.JSX.Element | null {
  const locale = useLocale();
  const parts = [
    { label: fromLabel, words: dateWords(from, locale) },
    { label: toLabel, words: dateWords(to, locale) },
  ].filter((p) => p.words !== null);
  if (parts.length === 0) return null;
  return (
    <p className="d-muted d-date-echo d-date-echo--range">
      {parts.map((p, i) => (
        <span key={p.label}>
          {i > 0 ? " · " : null}
          {p.label}: <bdi className="d-tnum">{p.words}</bdi>
        </span>
      ))}
    </p>
  );
}
