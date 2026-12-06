/**
 * RT-587 shared display parts for the sales list and detail. They render the
 * server's recorded values and label what is missing; they never compute a
 * value. Names follow their source (OD-534-6): `snapshot` as recorded,
 * `current` labelled "current name", `unavailable` "not recorded".
 */
import { useLocale, useT } from "@/i18n";
import { intlTag } from "@/i18n/locale";
import type { SaleItem } from "@/lib/sale-queries";
import {
  erpChipClass,
  erpStateKey,
  returnChipClass,
  returnStateKey,
  syncChipClass,
  syncStatusKey,
} from "@/sales-core/saleLogic";

/**
 * A business date: a calendar day fixed at capture in the store's zone. It is
 * formatted as a day, never as an instant, so no zone can move it.
 */
export function BusinessDate({ value }: Readonly<{ value: string }>): React.JSX.Element {
  const locale = useLocale();
  const [y, m, d] = value.split("-").map(Number);
  const day = new Date(Date.UTC(y, m - 1, d));
  const text = Number.isNaN(day.getTime())
    ? value
    : new Intl.DateTimeFormat(intlTag(locale), {
        timeZone: "UTC",
        day: "numeric",
        month: locale === "ar" ? "long" : "short",
        year: "numeric",
      }).format(day);
  return <time dateTime={value}>{text}</time>;
}

/**
 * RT-1009: an inclusive business-date range, compact ("1–7 Oct 2026"). Like
 * `BusinessDate` it formats calendar days in UTC, so no zone can move them.
 */
export function BusinessDateRange({
  from,
  to,
}: Readonly<{ from: string; to: string }>): React.JSX.Element {
  const locale = useLocale();
  const day = (value: string) => {
    const [y, m, d] = value.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  };
  const start = day(from);
  const end = day(to);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return <>{from === to ? from : `${from} – ${to}`}</>;
  }
  const format = new Intl.DateTimeFormat(intlTag(locale), {
    timeZone: "UTC",
    day: "numeric",
    month: locale === "ar" ? "long" : "short",
    year: "numeric",
  });
  return (
    <span>
      <time dateTime={from}>{format.formatRange(start, end)}</time>
    </span>
  );
}

/**
 * A recorded name or label, by its source. The name is isolated (it may be
 * Latin in Arabic copy, or the reverse), so the "current name" label keeps its
 * place on either side of it.
 */
export function RecordedName({
  name,
  source,
}: Readonly<{ name: string | null; source: string }>): React.JSX.Element {
  const t = useT();
  if (name === null || source === "unavailable") return <>{t("sales.value.notRecorded")}</>;
  const isolated = <bdi dir="auto">{name}</bdi>;
  return source === "current" ? (
    <>{t.rich("sales.value.currentName", { name: isolated })}</>
  ) : (
    isolated
  );
}

/** The terminal: none for a sale captured before device attribution (RT-77). */
export function DeviceName({
  device,
}: Readonly<{ device: SaleItem["device"] }>): React.JSX.Element {
  const t = useT();
  if (device.deviceRef === null && device.label === null) return <>{t("sales.device.none")}</>;
  return <RecordedName name={device.label} source={device.labelSource} />;
}

/** A recorded sale number or receipt id: machine data, isolated LTR. */
export function SaleNumber({ value }: Readonly<{ value: string | null }>): React.JSX.Element {
  const t = useT();
  if (value === null) return <>{t("sales.value.notRecorded")}</>;
  return <bdi dir="ltr">{value}</bdi>;
}

/** Status chips: text carries the meaning; colour only reinforces it. */
export function StatusChips({
  sale,
  showSystem = true,
}: Readonly<{ sale: SaleItem; showSystem?: boolean }>): React.JSX.Element | null {
  const t = useT();
  const hasReturn = sale.returnState !== "none";
  if (!showSystem && !sale.voided && !hasReturn) return null;
  return (
    <span className="sale-chips">
      {showSystem ? <span className={syncChipClass(sale)}>{t(syncStatusKey(sale))}</span> : null}
      {sale.voided ? <span className="badge badge--warning">{t("sales.chip.voided")}</span> : null}
      {hasReturn ? <span className={returnChipClass(sale)}>{t(returnStateKey(sale))}</span> : null}
      {showSystem ? <ErpChip state={sale.erpPostingState} /> : null}
    </span>
  );
}

export function ErpChip({ state }: Readonly<{ state: string }>): React.JSX.Element {
  const t = useT();
  const sale = { erpPostingState: state };
  return <span className={erpChipClass(sale)}>{t(erpStateKey(sale))}</span>;
}
