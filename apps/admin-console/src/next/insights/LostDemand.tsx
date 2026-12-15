import { useLostDemand } from "@/catalog-core/useLostDemand";
import { type Locale, type MessageKey, useT } from "@/i18n";
import type {
  LostDemandErrorRender,
  LostDemandReason,
  LostDemandRow,
  LostDemandSummary,
} from "@/lib/lost-demand-queries";
import {
  GROUP_BYS,
  GROUP_BY_KEY,
  LOST_DEMAND_RANGE_KEY,
  type LostDemandParams,
  type LostDemandSubject,
  REASONS,
  REASON_KEY,
  buildLostDemandQuery,
  isOutOfStockRow,
  paramsFromSearch,
  paramsToSearch,
  productIdsOf,
  subjectOf,
  validateLostDemandRange,
} from "@/lib/lostDemandLogic";
import { DEFAULT_COMPLETED_DAYS, addDays } from "@/sales-core/dailyLogic";
import type { SaleScope } from "@/sales-core/useSales";
import { useProductNames } from "@/stock-core/useCounts";
import { useId } from "react";
import { Link, useSearchParams } from "react-router";
import { ScrollRegion } from "../table";
import { dateTimeYearLabel, fmtInt, shortDate, shortRef } from "../today/format";
import type { ScopeStores } from "../types";
import { EmptyState, Note } from "../ui";
import { LoadingPanel } from "../workspace";
import { RangeFilter } from "./RangeFilter";
import type { InsightsCopy } from "./copy";
import { Count, Unknown } from "./dayCells";
import { Failure } from "./parts";

/**
 * RT-1835 Insights › Lost demand: the requests customers made that the store could not meet
 * (`consoleGetLostDemandSummary`, RT-1695). Read-only. The URL is the state (`from`, `to`, the
 * Insights default of 7 completed days and today; `group_by`, `reason`); the active store narrows the
 * read and no other store can be picked. Every count is the server's: a missing value is Unknown,
 * never 0, and a product is named only from the catalog (until then "Product …id"). The figures are
 * what the tills have sent (`received_only`), so the notice saying so is always shown.
 */
const LOW_STOCK_PATH = "/next/stock/low";
/** The catalog lookups of one render, as the VNext Stock record views cap them. */
const NAME_LOOKUP_LIMIT = 100;

/** A 400 about the period belongs at the To field; any other 400 says so there too. */
function fieldError(error: LostDemandErrorRender | undefined): MessageKey | undefined {
  if (error?.kind === "range") return LOST_DEMAND_RANGE_KEY[error.problem];
  return error?.kind === "field" ? "lostDemand.range.rejected" : undefined;
}

function Day({ day, locale }: Readonly<{ day: string | null | undefined; locale: Locale }>) {
  if (!day) return <Unknown />;
  return <bdi className="d-tnum">{shortDate(day, locale)}</bdi>;
}

/** The grouping and the reason filter: each writes the URL at once (one new read). */
function Options({
  params,
  onChange,
}: Readonly<{ params: LostDemandParams; onChange: (next: LostDemandParams) => void }>) {
  const t = useT();
  const id = useId();
  return (
    <form
      className="d-panel d-ins-extra"
      aria-label={t("lostDemand.options")}
      onSubmit={(e) => e.preventDefault()}
      // The options write the URL; they are not unsaved work for the shell's leave guard.
      data-dirty-guard="off"
    >
      <label className="d-field d-ins-currency" htmlFor={`${id}-group`}>
        <span className="lbl">{t("lostDemand.groupBy.label")}</span>
        <span className="d-input">
          <select
            id={`${id}-group`}
            value={params.groupBy}
            onChange={(e) =>
              onChange({ ...params, groupBy: e.target.value as LostDemandParams["groupBy"] })
            }
          >
            {GROUP_BYS.map((g) => (
              <option key={g} value={g}>
                {t(GROUP_BY_KEY[g])}
              </option>
            ))}
          </select>
        </span>
      </label>
      <label className="d-field d-ins-currency" htmlFor={`${id}-reason`}>
        <span className="lbl">{t("lostDemand.reason.label")}</span>
        <span className="d-input">
          <select
            id={`${id}-reason`}
            value={params.reason ?? ""}
            onChange={(e) =>
              onChange({
                ...params,
                reason: (e.target.value || undefined) as LostDemandReason | undefined,
              })
            }
          >
            <option value="">{t("lostDemand.reason.all")}</option>
            {REASONS.map((r) => (
              <option key={r} value={r}>
                {t(REASON_KEY[r])}
              </option>
            ))}
          </select>
        </span>
      </label>
    </form>
  );
}

/**
 * Always shown, also while the read loads or fails: the contract's `completeness` is always
 * `received_only` and its `gaps` always `terminals_may_hold_unsent_events`, so the figures are never
 * complete. In words: only what the tills have sent, an offline till may hold more, and a request is
 * not a sale.
 */
function ReceivedNotice() {
  const t = useT();
  return (
    <Note kind="info" title={t("lostDemand.notice.title")}>
      <p>{t("lostDemand.notice.received")}</p>
      <p>{t("lostDemand.notice.notSales")}</p>
    </Note>
  );
}

interface Names {
  product: ReadonlyMap<string, string>;
  store: ReadonlyMap<string, string>;
}

function Subject({
  subject,
  names,
  locale,
}: Readonly<{ subject: LostDemandSubject; names: Names; locale: Locale }>): React.JSX.Element {
  const t = useT();
  const ref = (id: string) => (
    <bdi dir="ltr" className="d-mono">
      {shortRef(id)}
    </bdi>
  );
  switch (subject.kind) {
    case "product": {
      const name = names.product.get(subject.id);
      if (name) return <bdi>{name}</bdi>;
      return (
        <span className="d-muted">
          {t.rich("lostDemand.subject.product", { id: ref(subject.id) })}
        </span>
      );
    }
    case "barcode":
      return (
        <>
          <span className="d-muted">{t("lostDemand.subject.barcode")}</span>{" "}
          <bdi dir="ltr" className="d-mono">
            {subject.code}
          </bdi>
        </>
      );
    case "text":
      return (
        <>
          <bdi>{subject.text}</bdi> <span className="d-tag">{t("lostDemand.subject.text")}</span>
        </>
      );
    case "reason":
      return <>{t(REASON_KEY[subject.reason])}</>;
    case "store": {
      const name = names.store.get(subject.id);
      if (name) return <bdi>{name}</bdi>;
      return (
        <span className="d-muted">
          {t.rich("lostDemand.subject.store", { id: ref(subject.id) })}
        </span>
      );
    }
    case "day":
      return <Day day={subject.day} locale={locale} />;
    default:
      return <Unknown />;
  }
}

function Context({
  summary,
  storeName,
  locale,
}: Readonly<{ summary: LostDemandSummary; storeName: string | null; locale: Locale }>) {
  const t = useT();
  const parts = [
    storeName
      ? t("lostDemand.context.store", { name: storeName })
      : t("lostDemand.context.allStores"),
    t("lostDemand.context.storeCount", { count: fmtInt(summary.scope.storeCount) }),
    t.rich("metrics.context.asOf", {
      asOf: <bdi className="d-tnum">{dateTimeYearLabel(summary.asOf, locale)}</bdi>,
    }),
  ];
  return (
    <div className="d-ins-context">
      <p className="d-muted">{parts.flatMap((p, i) => [i > 0 ? " · " : null, p])}</p>
    </div>
  );
}

function Report({
  summary,
  params,
  names,
  locale,
  lowStock,
}: Readonly<{
  summary: LostDemandSummary;
  params: LostDemandParams;
  names: Names;
  locale: Locale;
  lowStock: boolean;
}>) {
  const t = useT();
  const hintId = useId();
  const title = t("lostDemand.table.caption");
  if (summary.rows.length === 0) {
    return (
      <section className="d-panel">
        <EmptyState title={t("lostDemand.empty.title")}>{t("lostDemand.empty.body")}</EmptyState>
      </section>
    );
  }
  const groupBy = summary.groupBy;
  // The rows carry no reason unless grouped by it: a filtered report names its one reason.
  const reasonCol = groupBy !== "reason" && params.reason !== undefined;
  const linkOf = (row: LostDemandRow) => lowStock && isOutOfStockRow(row, params.reason);
  const nextCol = summary.rows.some(linkOf);
  return (
    <section className="d-panel" aria-labelledby="d-ins-lost-h">
      <div className="d-panel__h">
        <h2 id="d-ins-lost-h">{title}</h2>
      </div>
      {summary.truncated ? (
        <p id={hintId} className="d-muted d-ins-hint">
          {t("lostDemand.truncated", { shown: fmtInt(summary.rows.length) })}
        </p>
      ) : null}
      <ScrollRegion caption={title}>
        <table
          className="d-table d-ins-table"
          aria-describedby={summary.truncated ? hintId : undefined}
        >
          <caption className="d-sr">{title}</caption>
          <thead>
            <tr>
              <th scope="col">{t(GROUP_BY_KEY[groupBy])}</th>
              {reasonCol ? <th scope="col">{t("lostDemand.reason.label")}</th> : null}
              <th scope="col" className="r">
                {t("lostDemand.col.events")}
              </th>
              <th scope="col" className="r">
                {t("lostDemand.col.quantity")}
              </th>
              <th scope="col">{t("lostDemand.col.first")}</th>
              <th scope="col">{t("lostDemand.col.last")}</th>
              {nextCol ? <th scope="col">{t("lostDemand.col.next")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {summary.rows.map((row, i) => (
              // A key's one field is unique within a read; the index keeps an unknown key apart.
              <tr key={`${i}:${JSON.stringify(row.key)}`} data-row={i}>
                <th scope="row">
                  <Subject subject={subjectOf(row.key)} names={names} locale={locale} />
                </th>
                {reasonCol && params.reason ? <td>{t(REASON_KEY[params.reason])}</td> : null}
                <td className="r">
                  <Count value={row.events} />
                </td>
                <td className="r">
                  <Count value={row.quantity} />
                </td>
                <td>
                  <Day day={row.firstSeenDay} locale={locale} />
                </td>
                <td>
                  <Day day={row.lastSeenDay} locale={locale} />
                </td>
                {nextCol ? (
                  <td className="d-ins-repair">
                    {linkOf(row) ? (
                      <Link to={LOW_STOCK_PATH}>{t("lostDemand.lowStock")}</Link>
                    ) : null}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">{t("lostDemand.row.total")}</th>
              {reasonCol ? <td /> : null}
              <td className="r">
                <Count value={summary.totals?.events} />
              </td>
              <td className="r">
                <Count value={summary.totals?.quantity} />
              </td>
              <td />
              <td />
              {nextCol ? <td /> : null}
            </tr>
          </tfoot>
        </table>
      </ScrollRegion>
    </section>
  );
}

export function InsightsLostDemand({
  c,
  scope,
  today,
  locale,
  storeName,
  lowStock,
  useStores,
}: Readonly<{
  c: InsightsCopy;
  scope: SaleScope;
  today: string;
  locale: Locale;
  storeName: string | null;
  /** The member may open Stock › Low stock (the same gate as the Stock workspace's tab). */
  lowStock: boolean;
  /** The scope's store list (`adapter.useStores`), for the names of store rows. */
  useStores: () => ScopeStores;
}>): React.JSX.Element {
  const t = useT();
  const [search, setSearch] = useSearchParams();
  const params = paramsFromSearch(search, {
    from: addDays(today, -DEFAULT_COMPLETED_DAYS),
    to: today,
  });
  const invalid = Object.keys(validateLostDemandRange(params)).length > 0;
  const query = invalid ? null : buildLostDemandQuery(params, scope.activeStoreId);
  const read = useLostDemand(scope, query);
  const stores = useStores();
  const ids = productIdsOf(read.summary?.rows ?? []).slice(0, NAME_LOOKUP_LIMIT);
  const products = useProductNames(scope, ids);
  const names: Names = {
    product: products,
    store: new Map(stores.rows.flatMap((s) => (s.name ? [[s.id, s.name] as const] : []))),
  };
  const write = (next: LostDemandParams) => setSearch(paramsToSearch(next));
  const body = () => {
    // Nothing is read for an invalid period (the filter says why) or before a tenant is active.
    if (query === null || !scope.tenantId) return null;
    const { summary, error } = read;
    if (summary === undefined || error) {
      return error ? (
        <Failure c={c} error={error} retry={read.retry} />
      ) : (
        <LoadingPanel label={c.loadingLabel} height={260} />
      );
    }
    return (
      <>
        <Context summary={summary} storeName={storeName} locale={locale} />
        <Report
          summary={summary}
          params={params}
          names={names}
          locale={locale}
          lowStock={lowStock}
        />
      </>
    );
  };
  return (
    <div className="d-stack">
      <RangeFilter
        c={c}
        validate={validateLostDemandRange}
        note={t("lostDemand.range.note")}
        serverError={fieldError(read.error)}
        today={today}
        range={{ from: params.from, to: params.to }}
        onApply={(range) => write({ ...params, ...range })}
      />
      <Options params={params} onChange={write} />
      <ReceivedNotice />
      {body()}
    </div>
  );
}
