import { type Locale, Money, formatMoney, useT } from "@/i18n";
import type {
  CashDifferences,
  CashLimits,
  CurrencyDifferences,
  StoreCashDifferences,
} from "@/lib/cash-differences-queries";
import { hasGaps, noDifference, shiftListLink } from "@/lib/cashDifferencesLogic";
import { rangeFromSearch, validateCashierRange } from "@/lib/cashierExceptionsLogic";
import { DEFAULT_COMPLETED_DAYS, addDays } from "@/sales-core/dailyLogic";
import type { SaleScope } from "@/sales-core/useSales";
import { Link, useSearchParams } from "react-router";
import { CountReadError } from "../stock/countParts";
import { DocTable } from "../table";
import { fmtInt, shortDate } from "../today/format";
import { EmptyState, Note } from "../ui";
import { LoadingPanel } from "../workspace";
import type { InsightsCopy } from "./copy";
import { ReviewRange, ScopeContext } from "./reviewParts";
import { useCashDifferences } from "./useCashDifferences";

/**
 * RTV-144 Insights › Cash differences: per store and currency, what the received shift closes say
 * was short and what was over, as two figures that are never netted, the closes at or over the
 * served review limit, a repeated shortage, and what is not in the figures
 * (`consoleGetCashDifferences`). Read-only, in the server's order. No person or user id is shown.
 * The URL holds the period (`from`, `to`; default the last 7 completed days); the active store
 * narrows the read. The caution that a difference is something to review is always shown, and no
 * state says that all is well.
 */
const READ_KEYS = {
  failed: "cashDifferences.error.failed",
  notFound: "cashDifferences.error.notFound",
} as const;

/** The closes at or over the served limit, with the limit; a currency without one says so. */
function LimitCell({ row, limits }: Readonly<{ row: CurrencyDifferences; limits: CashLimits }>) {
  const t = useT();
  if (row.closesAtOrOverLimit === null) {
    return (
      <td className="r">
        <span className="d-muted">{t("cashDifferences.cell.noLimit")}</span>
      </td>
    );
  }
  return (
    <td className="r">
      <bdi dir="ltr" className="d-num">
        {fmtInt(row.closesAtOrOverLimit)}
      </bdi>
      <span className="d-cx-sub d-muted">
        {t.rich("cashDifferences.cell.limit", {
          amount: <Money value={limits.perShift} currency={limits.currencyCode} />,
        })}
      </span>
    </td>
  );
}

function Table({ store, limits }: Readonly<{ store: StoreCashDifferences; limits: CashLimits }>) {
  const t = useT();
  const caption = t("cashDifferences.table.caption", { store: store.storeName });
  const num = (n: number) => <bdi dir="ltr">{fmtInt(n)}</bdi>;
  return (
    <DocTable
      caption={caption}
      className="d-ins-table d-cx-table"
      head={
        <>
          <th scope="col">{t("cashDifferences.col.currency")}</th>
          <th scope="col" className="r">
            {t("cashDifferences.col.short")}
          </th>
          <th scope="col" className="r">
            {t("cashDifferences.col.over")}
          </th>
          <th scope="col" className="r">
            {t("cashDifferences.col.withDifference")}
          </th>
          <th scope="col" className="r">
            {t("cashDifferences.col.limit")}
          </th>
        </>
      }
    >
      {store.currencies.map((row) => (
        <tr key={row.currencyCode}>
          <th scope="row">
            <bdi dir="ltr">{row.currencyCode}</bdi>
          </th>
          <td className="r">
            <Money value={row.shortTotal} currency={row.currencyCode} className="d-num" />
          </td>
          <td className="r">
            <Money value={row.overTotal} currency={row.currencyCode} className="d-num" />
          </td>
          <td className="r">
            <span className="d-tnum">
              {t.rich("cashDifferences.cell.ofCounted", {
                count: num(row.closesWithDifference),
                counted: num(row.countedCloses),
              })}
            </span>
            {row.countedForcedCloses > 0 ? (
              <span className="d-cx-sub d-muted">
                {t.rich("cashDifferences.cell.forced", {
                  count: num(row.countedForcedCloses),
                })}
              </span>
            ) : null}
          </td>
          <LimitCell row={row} limits={limits} />
        </tr>
      ))}
    </DocTable>
  );
}

function Repeated({
  store,
  limits,
  locale,
}: Readonly<{ store: StoreCashDifferences; limits: CashLimits; locale: Locale }>) {
  const t = useT();
  const found = store.repeatedShortage;
  if (!found) return null;
  const date = (d: string) => <bdi className="d-tnum">{shortDate(d, locale)}</bdi>;
  return (
    <div className="d-cx-pad">
      <h3>{t("cashDifferences.repeated.title")}</h3>
      <p>
        {t.rich("cashDifferences.repeated.figures", {
          count: <bdi dir="ltr">{fmtInt(found.shortCloses)}</bdi>,
          total: <Money value={found.shortTotal} currency={limits.currencyCode} />,
          from: date(found.windowFrom),
          to: date(found.windowTo),
        })}
      </p>
      <p>
        {t.rich("cashDifferences.repeated.note", {
          days: <bdi dir="ltr">{fmtInt(limits.repeated.days)}</bdi>,
        })}
      </p>
    </div>
  );
}

/** What the figures leave out, only what is there. */
function Gaps({ store }: Readonly<{ store: StoreCashDifferences }>) {
  const t = useT();
  if (!hasGaps(store)) return null;
  const gaps = [
    ["cashDifferences.gaps.uncounted", store.uncountedForcedCloses],
    ["cashDifferences.gaps.open", store.openShifts],
    ["cashDifferences.gaps.silent", store.silentTills],
  ] as const;
  return (
    <div className="d-cx-pad">
      <h3>{t("cashDifferences.gaps.title")}</h3>
      <ul className="d-cx-gaps">
        {gaps
          .filter(([, count]) => count > 0)
          .map(([key, count]) => (
            <li key={key}>{t.rich(key, { count: <bdi dir="ltr">{fmtInt(count)}</bdi> })}</li>
          ))}
      </ul>
    </div>
  );
}

/** The store's closes in the classic shift list: all with a difference, and those at the limit. */
function Drill({
  store,
  data,
}: Readonly<{ store: StoreCashDifferences; data: CashDifferences }>): React.JSX.Element | null {
  const t = useT();
  if (!store.currencies.some((c) => c.closesWithDifference > 0)) return null;
  const { currencyCode, perShift } = data.limits;
  const atLimit = store.currencies.some(
    (c) => c.currencyCode === currencyCode && (c.closesAtOrOverLimit ?? 0) > 0,
  );
  const amount = formatMoney(perShift, currencyCode);
  const name = store.storeName;
  return (
    <p className="d-cx-pad">
      <Link
        className="d-cx-drill"
        to={shiftListLink(store.storeRef, data)}
        aria-label={t("cashDifferences.drill.allFor", { name })}
      >
        {t("cashDifferences.drill.all")}
      </Link>
      {atLimit ? (
        <>
          {" · "}
          <Link
            className="d-cx-drill"
            to={shiftListLink(store.storeRef, data, { amount: perShift, currency: currencyCode })}
            aria-label={t("cashDifferences.drill.limitFor", { amount, name })}
          >
            {t("cashDifferences.drill.limit", { amount })}
          </Link>
        </>
      ) : null}
    </p>
  );
}

function Store({
  store,
  data,
  shiftList,
  locale,
}: Readonly<{
  store: StoreCashDifferences;
  data: CashDifferences;
  shiftList: boolean;
  locale: Locale;
}>) {
  const t = useT();
  const heading = `d-ins-cd-${store.storeRef}`;
  return (
    <section className="d-panel" aria-labelledby={heading}>
      <div className="d-panel__h">
        <h2 id={heading}>
          <bdi>{store.storeName}</bdi>
        </h2>
      </div>
      {store.currencies.length > 0 ? (
        <Table store={store} limits={data.limits} />
      ) : (
        <p className="d-cx-pad">{t("cashDifferences.empty.noCloses")}</p>
      )}
      {shiftList ? <Drill store={store} data={data} /> : null}
      <Repeated store={store} limits={data.limits} locale={locale} />
      {noDifference(store) ? (
        <p className="d-cx-pad">{t("cashDifferences.empty.noDifference")}</p>
      ) : null}
      <Gaps store={store} />
    </section>
  );
}

export function InsightsCashDifferences({
  c,
  scope,
  today,
  locale,
  storeName,
  shiftList,
}: Readonly<{
  c: InsightsCopy;
  scope: SaleScope;
  today: string;
  locale: Locale;
  storeName: string | null;
  /** The member may open the classic shift list (its `/shift-closes` gate). */
  shiftList: boolean;
}>): React.JSX.Element {
  const t = useT();
  const [search, setSearch] = useSearchParams();
  // Completed days only: a shift of today is usually still open.
  const range = rangeFromSearch(search, {
    from: addDays(today, -DEFAULT_COMPLETED_DAYS),
    to: addDays(today, -1),
  });
  const invalid = Object.keys(validateCashierRange(range)).length > 0;
  const read = useCashDifferences(scope, invalid ? null : range);
  const rejected = read.error?.kind === "rejected";
  const failure = (error: NonNullable<typeof read.error>) => (
    <section className="d-panel d-cx-pad">
      <CountReadError error={error} keys={READ_KEYS} retry={read.retry} retryLabel={c.retry} />
    </section>
  );
  const body = () => {
    // Nothing is read for an invalid period (the filter says why) or before a tenant is active.
    if (invalid || !scope.tenantId || rejected) return null;
    if (read.error) return failure(read.error);
    const data = read.data;
    if (!data) return <LoadingPanel label={c.loadingLabel} height={260} />;
    return (
      <>
        <ScopeContext facts={data} storeName={storeName} locale={locale} />
        {read.inlineError ? failure(read.inlineError) : null}
        {data.stores.length === 0 ? (
          <section className="d-panel">
            <EmptyState title={t("cashDifferences.empty.noCloses")} />
          </section>
        ) : null}
        {data.stores.map((store) => (
          <Store
            key={store.storeRef}
            store={store}
            data={data}
            shiftList={shiftList}
            locale={locale}
          />
        ))}
      </>
    );
  };
  return (
    <div className="d-stack">
      <ReviewRange c={c} today={today} range={range} rejected={rejected} onApply={setSearch} />
      <Note kind="info">
        <p>{t("cashDifferences.caution.lead")}</p>
        <p>{t("cashDifferences.caution.zero")}</p>
      </Note>
      {body()}
      <p className="d-muted d-cx-pad">{t("cashDifferences.note")}</p>
    </div>
  );
}
