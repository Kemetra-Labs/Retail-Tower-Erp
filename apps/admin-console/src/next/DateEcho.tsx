import { type Locale, useLocale } from "@/i18n";

/**
 * RT-1803: a native date field draws its value in the browser's own order (mm/dd/yyyy on an
 * English-US browser), which an Egyptian reader can take for day-first. The chosen value is echoed
 * under the field in words, in the page language ("الجمعة، 11 ديسمبر 2026"), so the date read is the
 * date entered. The value is a wall-clock string ("YYYY-MM-DD" or "YYYY-MM-DDTHH:mm"): it is shown
 * as written, never shifted by a time zone.
 */
export function dateWords(value: string, locale: Locale): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi] = m;
  const at = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  if (Number.isNaN(at.getTime())) return null;
  const day = new Intl.DateTimeFormat(locale === "ar" ? "ar-EG-u-nu-latn" : "en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(at);
  return h === undefined ? day : `${day} ${h}:${mi}`;
}

export function DateEcho({ value }: Readonly<{ value: string }>): React.JSX.Element | null {
  const words = dateWords(value, useLocale());
  if (!words) return null;
  return (
    <p className="d-muted d-date-echo" aria-live="polite">
      <bdi className="d-tnum">{words}</bdi>
    </p>
  );
}
