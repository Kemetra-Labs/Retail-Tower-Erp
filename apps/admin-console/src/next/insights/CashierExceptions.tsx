import { type Locale, type MessageKey, useT } from "@/i18n";
import type {
  CashierEntry,
  CashierPageFacts,
  ExceptionRate,
  OperatorExceptions,
  StoreMedian,
} from "@/lib/cashier-exceptions-queries";
import {
  RATE_COPY,
  RATE_IDS,
  type RateId,
  buildCashierQuery,
  gapKey,
  operatorIdsOf,
  rangeFromSearch,
  ratePercent,
  rateView,
  receiptsLink,
  validateCashierRange,
} from "@/lib/cashierExceptionsLogic";
import { usePeopleNames } from "@/lib/usePeopleNames";
import { DEFAULT_COMPLETED_DAYS, addDays } from "@/sales-core/dailyLogic";
import type { SaleScope } from "@/sales-core/useSales";
import type { PagedState } from "@/stock-core/inventoryRead";
import { Link, useSearchParams } from "react-router";
import { CountReadError } from "../stock/countParts";
import { ScrollRegion } from "../table";
import { dateTimeYearLabel, fmtInt, shortDate, shortRef } from "../today/format";
import type { ScopeStores } from "../types";
import { EmptyState, Note } from "../ui";
import { LoadMoreButton, LoadingPanel } from "../workspace";
import { RangeFilter } from "./RangeFilter";
import type { InsightsCopy } from "./copy";
import { useCashierExceptions } from "./useCashierExceptions";

/**
 * RT-1838 Insights › Cashier exceptions: per cashier, the received sales and the void, return,
 * manual discount, manager approval, forced close and cash variance rates, each with its numerator
 * and denominator, next to the store median (`consoleGetCashierExceptionSummary`, RT-1837).
 * Read-only. The URL holds the period (`from`, `to`, the Insights default of 7 completed days and
 * today); the active store narrows the read and no other store can be picked. Rows stay in the
 * server's order (store, then user id): nothing here ranks, scores or re-sorts a person, and a
 * rate the server did not show is words ("Too few sales"), never 0%. People are named only from the
 * people read; until then a neutral "User …id". The notice that a high rate is a reason to look, not
 * proof, and the received-only gaps are always shown.
 */
const READ_KEYS = {
  failed: "cashierExceptions.error.failed",
  notFound: "cashierExceptions.error.notFound",
} as const;

/** The notice: what the figures mean and what they leave out. Shown also while loading or failed. */
function Notice({ facts }: Readonly<{ facts: CashierPageFacts | undefined }>) {
  const t = useT();
  // Before a read the contract's three gaps are stated anyway: every read states all three.
  const gaps = facts?.gaps ?? [
    "unsynced_till_facts",
    "manual_discounts_provenance",
    "manager_approvals_provenance",
  ];
  return (
    <Note kind="info" title={t("cashierExceptions.notice.title")}>
      <p>{t("cashierExceptions.notice.look")}</p>
      <p>{t("cashierExceptions.notice.noRank")}</p>
      <p>
        {t.rich("cashierExceptions.notice.floor", {
          floor: <bdi dir="ltr">{fmtInt(facts?.sampleFloor ?? 30)}</bdi>,
        })}
      </p>
      <p>{t("cashierExceptions.notice.received")}</p>
      <ul className="d-cx-gaps">
        {gaps.map((g) => (
          <li key={g}>{t(gapKey(g))}</li>
        ))}
      </ul>
      <p>{t("cashierExceptions.notice.drill")}</p>
    </Note>
  );
}

function Context({
  facts,
  storeName,
  locale,
}: Readonly<{ facts: CashierPageFacts; storeName: string | null; locale: Locale }>) {
  const t = useT();
  const parts = [
    storeName
      ? t("cashierExceptions.context.store", { name: storeName })
      : t("cashierExceptions.context.allStores"),
    t.rich("cashierExceptions.context.period", {
      from: <bdi className="d-tnum">{shortDate(facts.from, locale)}</bdi>,
      to: <bdi className="d-tnum">{shortDate(facts.to, locale)}</bdi>,
    }),
    t.rich("metrics.context.asOf", {
      asOf: <bdi className="d-tnum">{dateTimeYearLabel(facts.asOf, locale)}</bdi>,
    }),
  ];
  return (
    <p className="d-muted d-ins-context d-cx-pad">
      {parts.flatMap((p, i) => [i > 0 ? " · " : null, p])}
    </p>
  );
}

interface Names {
  people: ReadonlyMap<string, string>;
  stores: ReadonlyMap<string, string>;
}

/** The cashier: a resolved name, else a neutral "User …id"; the store under it when several are in scope. */
function Person({
  row,
  names,
  floor,
  showStore,
  link,
}: Readonly<{
  row: OperatorExceptions;
  names: Names;
  floor: number;
  showStore: boolean;
  link: string | null;
}>) {
  const t = useT();
  const name = names.people.get(row.operatorUserRef.toLowerCase());
  const ref = (id: string) => (
    <bdi dir="ltr" className="d-mono">
      {shortRef(id)}
    </bdi>
  );
  const store = names.stores.get(row.storeRef.toLowerCase());
  return (
    <>
      {name ? (
        <span className="d-cx-name">
          <bdi>{name}</bdi>
        </span>
      ) : (
        <span className="d-cx-name">
          {t.rich("cashierExceptions.person.unnamed", { id: ref(row.operatorUserRef) })}
        </span>
      )}
      {showStore ? (
        <span className="d-cx-sub d-muted">
          {store
            ? t.rich("cashierExceptions.person.store", { name: <bdi>{store}</bdi> })
            : t.rich("cashierExceptions.person.storeRef", { id: ref(row.storeRef) })}
        </span>
      ) : null}
      <span className="d-cx-sub">
        {t.rich("cashierExceptions.person.sales", {
          count: <bdi dir="ltr">{fmtInt(row.receivedSales)}</bdi>,
        })}
      </span>
      {row.sampleState === "insufficient_sample" ? (
        <span className="d-cx-sub d-tag">
          {t.rich("cashierExceptions.person.belowFloor", {
            floor: <bdi dir="ltr">{fmtInt(floor)}</bdi>,
          })}
        </span>
      ) : null}
      {link ? (
        <Link
          className="d-cx-drill"
          to={link}
          aria-label={t("cashierExceptions.person.drillFor", {
            name: name ?? shortRef(row.operatorUserRef),
          })}
        >
          {t("cashierExceptions.person.drill")}
        </Link>
      ) : null}
    </>
  );
}

const RATE_WORD: Readonly<Record<"too-few" | "no-base", MessageKey>> = {
  "too-few": "cashierExceptions.cell.tooFew",
  "no-base": "cashierExceptions.cell.noBase",
};

/** One rate: the served percentage or why there is none, its numerator / denominator, the median. */
function RateCell({
  rate,
  sampleState,
  median,
}: Readonly<{
  rate: ExceptionRate;
  sampleState: OperatorExceptions["sampleState"];
  median: StoreMedian | undefined;
}>) {
  const t = useT();
  const view = rateView(rate, sampleState);
  return (
    <td className="r">
      {view.kind === "ok" ? (
        <bdi dir="ltr" className="d-num d-cx-rate">
          {view.percent}
        </bdi>
      ) : (
        <span className="d-muted">{t(RATE_WORD[view.kind])}</span>
      )}
      <bdi dir="ltr" className="d-cx-sub d-num">
        {`${fmtInt(rate.numerator)} / ${fmtInt(rate.denominator)}`}
      </bdi>
      <span className="d-cx-sub d-muted">
        {median?.median
          ? t.rich("cashierExceptions.cell.median", {
              value: <bdi dir="ltr">{ratePercent(median.median)}</bdi>,
            })
          : t("cashierExceptions.cell.noMedian")}
      </span>
    </td>
  );
}

function Row({
  entry,
  names,
  showStore,
  sales,
}: Readonly<{ entry: CashierEntry; names: Names; showStore: boolean; sales: boolean }>) {
  const { row, peer, page } = entry;
  return (
    <tr>
      <th scope="row">
        <Person
          row={row}
          names={names}
          floor={page.sampleFloor}
          showStore={showStore}
          link={sales ? receiptsLink(row, page.to) : null}
        />
      </th>
      {RATE_IDS.map((id) => (
        <RateCell
          key={id}
          rate={row.rates[id]}
          sampleState={row.sampleState}
          median={peer?.medians[id]}
        />
      ))}
    </tr>
  );
}

function Table({
  rows,
  names,
  showStore,
  sales,
}: Readonly<{
  rows: readonly CashierEntry[];
  names: Names;
  showStore: boolean;
  sales: boolean;
}>) {
  const t = useT();
  const caption = t("cashierExceptions.table.caption");
  const head = (id: RateId) => (
    <th key={id} scope="col" className="r">
      {t(RATE_COPY[id].title)}
      <span className="d-cx-sub d-muted">{t(RATE_COPY[id].base)}</span>
    </th>
  );
  return (
    <ScrollRegion caption={caption}>
      <table className="d-table d-ins-table d-cx-table">
        <caption className="d-sr">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{t("cashierExceptions.col.cashier")}</th>
            {RATE_IDS.map(head)}
          </tr>
        </thead>
        <tbody>
          {rows.map((entry) => (
            <Row
              key={`${entry.row.storeRef}/${entry.row.operatorUserRef}`}
              entry={entry}
              names={names}
              showStore={showStore}
              sales={sales}
            />
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function Body({
  c,
  list,
  names,
  storeName,
  showStore,
  sales,
  locale,
}: Readonly<{
  c: InsightsCopy;
  list: PagedState<CashierEntry>;
  names: Names;
  storeName: string | null;
  showStore: boolean;
  sales: boolean;
  locale: Locale;
}>) {
  const t = useT();
  if (list.isLoading) return <LoadingPanel label={c.loadingLabel} height={260} />;
  // A 400 about the period is the filter's, at the To field.
  if (list.error?.kind === "rejected") return null;
  if (list.error) {
    return (
      <section className="d-panel d-cx-pad">
        <CountReadError
          error={list.error}
          keys={READ_KEYS}
          retry={list.retry}
          retryLabel={c.retry}
        />
      </section>
    );
  }
  const first = list.rows[0];
  if (!first) {
    return (
      <section className="d-panel">
        <EmptyState title={t("cashierExceptions.empty.title")}>
          {t("cashierExceptions.empty.body")}
        </EmptyState>
      </section>
    );
  }
  const title = t("cashierExceptions.title");
  return (
    <section className="d-panel" aria-labelledby="d-ins-cx-h">
      <div className="d-panel__h">
        <h2 id="d-ins-cx-h">{title}</h2>
        <span className="d-muted">
          {t("cashierExceptions.shown", { count: fmtInt(list.rows.length) })}
        </span>
      </div>
      <Context facts={first.page} storeName={storeName} locale={locale} />
      <Table rows={list.rows} names={names} showStore={showStore} sales={sales} />
      {list.inlineError ? (
        <div className="d-cx-pad">
          <CountReadError
            error={list.inlineError}
            keys={READ_KEYS}
            retry={list.retry}
            retryLabel={c.retry}
          />
        </div>
      ) : null}
      {list.hasMore ? (
        <div className="d-tfoot d-cx-pad">
          <LoadMoreButton
            busy={list.isFetchingNextPage || list.isFetching}
            onLoad={list.loadMore}
            label={t("cashierExceptions.loadMore")}
            busyLabel={c.loadingLabel}
          />
        </div>
      ) : null}
    </section>
  );
}

export function InsightsCashierExceptions({
  c,
  scope,
  today,
  locale,
  storeName,
  sales,
  useStores,
}: Readonly<{
  c: InsightsCopy;
  scope: SaleScope;
  today: string;
  locale: Locale;
  storeName: string | null;
  /** The member may open Sales › Receipts (its `/sales` gate): only then is the drill-down offered. */
  sales: boolean;
  /** The scope's store list (`adapter.useStores`), for the store under each cashier. */
  useStores: () => ScopeStores;
}>): React.JSX.Element {
  const t = useT();
  const [search, setSearch] = useSearchParams();
  const range = rangeFromSearch(search, {
    from: addDays(today, -DEFAULT_COMPLETED_DAYS),
    to: today,
  });
  const invalid = Object.keys(validateCashierRange(range)).length > 0;
  const query = invalid ? null : buildCashierQuery(range, scope.activeStoreId);
  const list = useCashierExceptions(scope, query ? range : null);
  const stores = useStores();
  const people = usePeopleNames(operatorIdsOf(list.rows.map((e) => e.row)));
  const names: Names = {
    people,
    stores: new Map(
      stores.rows.flatMap((s) => (s.name ? [[s.id.toLowerCase(), s.name] as const] : [])),
    ),
  };
  // Only the first read blames the period; a refused "Show more" (e.g. a stale cursor) shows in the body.
  const rejected = list.error?.kind === "rejected";
  return (
    <div className="d-stack">
      <RangeFilter
        c={c}
        validate={validateCashierRange}
        note={t("cashierExceptions.range.note")}
        serverError={rejected ? "cashierExceptions.range.rejected" : undefined}
        today={today}
        range={range}
        onApply={(next) => setSearch(new URLSearchParams({ from: next.from, to: next.to }))}
      />
      <Notice facts={list.rows[0]?.page} />
      {query === null || !scope.tenantId ? null : (
        <Body
          c={c}
          list={list}
          names={names}
          storeName={storeName}
          showStore={scope.activeStoreId === null}
          sales={sales}
          locale={locale}
        />
      )}
    </div>
  );
}
