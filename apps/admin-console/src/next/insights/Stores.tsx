import { type Locale, type MessageKey, useT } from "@/i18n";
import type { SalesByStore, SalesByStoreErrorRender } from "@/lib/sales-by-store-queries";
import { RANGE_PROBLEM_KEY } from "@/sales-core/dailyLogic";
import {
  DEFAULT_CURRENCY,
  type ReportModel,
  type ReportParams,
  buildQuery,
  currencyOptions,
  paramsFromSearch,
  paramsToSearch,
  presetRange,
  rangeProblem,
  reportModel,
  selectedRow,
} from "@/sales-core/storeLogic";
import { useSalesByStore } from "@/sales-core/useSalesByStore";
import { type ReactNode, useId, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { AskSlot } from "../sales/AskSlot";
import { Amt } from "../sales/parts";
import { fmtInt, shortDate } from "../today/format";
import { Switch } from "../ui";
import { LoadingPanel } from "../workspace";
import { RangeFilter } from "./RangeFilter";
import { SalesChangePanel } from "./SalesChange";
import type { InsightsCopy } from "./copy";
import { Failure } from "./parts";
import { Figures, Matrix, Ranking, StorePanel } from "./storeParts";

/**
 * RT-1782 Insights › Sales by store (RT-1748 plan, I2): the full by-store report on the one
 * `consoleGetSalesByStore` read the classic `/sales-by-store` makes (same query, same cache key). The
 * URL is the state, with the classic names (`from`, `to`, `currency`, `compare=none`); an invalid
 * period sends nothing. The report ranks every store of the scope: the active store does not filter
 * it (the contract has no store parameter). Every figure is the server's (AI-13).
 */

/** A 400 about the period belongs at the To field; any other 400 says so there too. */
function fieldError(error: SalesByStoreErrorRender | undefined): MessageKey | undefined {
  if (error?.kind === "range") return RANGE_PROBLEM_KEY[error.problem];
  return error?.kind === "field" ? "salesByStore.rejected" : undefined;
}

/** The previous-period switch and the ranking currency: each writes the URL at once (one new read). */
function Controls({
  params,
  currencies,
  onChange,
}: Readonly<{
  params: ReportParams;
  currencies: readonly string[];
  onChange: (next: ReportParams) => void;
}>) {
  const t = useT();
  const id = useId();
  const comparing = params.compare === "previous_period";
  return (
    <>
      <Switch
        label={t("salesByStore.compare.label")}
        checked={comparing}
        onChange={() => onChange({ ...params, compare: comparing ? "none" : "previous_period" })}
      />
      <label className="d-field d-ins-currency" htmlFor={`${id}-cur`}>
        <span className="lbl">{t("salesByStore.currency.label")}</span>
        <span className="d-input">
          <select
            id={`${id}-cur`}
            value={params.currency}
            onChange={(e) => onChange({ ...params, currency: e.target.value })}
          >
            {currencies.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </span>
      </label>
    </>
  );
}

/** The read time in the scope's one store zone (the classic rule); with several zones, the device's. */
function asOfLabel(iso: string, locale: Locale, zone: string | undefined): string {
  return new Intl.DateTimeFormat(locale === "ar" ? "ar-EG-u-nu-latn" : "en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: zone,
  }).format(new Date(iso));
}

function Context({
  c,
  report,
  model,
  locale,
}: Readonly<{ c: InsightsCopy; report: SalesByStore; model: ReportModel; locale: Locale }>) {
  const t = useT();
  const zones = model.zones.join(locale === "ar" ? "، " : ", ");
  const received = model.scopeTotal;
  const parts: ReactNode[] = [
    t("salesByStore.context.scope", { count: fmtInt(report.storeCount) }),
    `${t("salesByStore.fact.withoutSales")}: ${fmtInt(report.storesWithoutSales)}`,
    t("salesDaily.context.calendar"),
    zones
      ? t.rich(model.zones.length === 1 ? "metrics.context.zone" : "metrics.context.zones", {
          zone: <bdi dir="ltr">{zones}</bdi>,
          zones: <bdi dir="ltr">{zones}</bdi>,
        })
      : null,
    t.rich("metrics.context.asOf", {
      asOf: (
        <bdi className="d-tnum">
          {asOfLabel(report.asOf, locale, model.zones.length === 1 ? model.zones[0] : undefined)}
        </bdi>
      ),
    }),
    model.comparing
      ? t.rich("salesByStore.context.baseline", {
          range: (
            <bdi className="d-tnum">
              {`${shortDate(report.baseline.from, locale)} – ${shortDate(report.baseline.to, locale)}`}
            </bdi>
          ),
        })
      : t("salesByStore.context.noCompare"),
    model.includesSoFar ? t("salesByStore.context.soFar") : null,
  ];
  return (
    <div className="d-ins-context">
      <p className="d-muted">
        {parts.filter(Boolean).flatMap((p, i) => [i > 0 ? " · " : null, p])}
      </p>
      <p className="d-ins-facts">
        {t("salesByStore.fact.received")}:{" "}
        {received ? (
          <Amt value={received.total} code={report.currency} />
        ) : (
          <span className="d-num">0</span>
        )}
      </p>
      <p className="d-muted">{c.storesScopeNote}</p>
      <p className="d-muted">{t("metrics.context.completeness")}</p>
    </div>
  );
}

function Notes({ report, model }: Readonly<{ report: SalesByStore; model: ReportModel }>) {
  const t = useT();
  const allUnranked = report.rankable && model.rows.every((r) => !r.ranked);
  if (report.rankable && !allUnranked) return null;
  return (
    <p className="d-muted d-ins-note">
      {report.rankable
        ? t("salesByStore.allUnranked", { currency: report.currency })
        : t("salesByStore.rank.notRankable")}
    </p>
  );
}

function Report({
  c,
  report,
  model,
  locale,
  storeLinks,
  tenantId,
}: Readonly<{
  tenantId: string | null;
  c: InsightsCopy;
  report: SalesByStore;
  model: ReportModel;
  locale: Locale;
  storeLinks: boolean;
}>) {
  const t = useT();
  const [chosen, choose] = useState<string | null>(null);
  const picked = selectedRow(model.rows, chosen);
  if (!picked || report.storeCount === 0) {
    return (
      <section className="d-panel">
        <div className="d-empty">
          <h3>{t("salesByStore.empty")}</h3>
          <p>{t("salesByStore.emptyHint")}</p>
        </div>
      </section>
    );
  }
  const ref = picked.store.storeRef;
  return (
    <>
      <Context c={c} report={report} model={model} locale={locale} />
      <Notes report={report} model={model} />
      <Ranking c={c} report={report} model={model} pickedRef={ref} onPick={choose} />
      <div className="d-ins-split">
        <Matrix report={report} model={model} pickedRef={ref} locale={locale} />
        <StorePanel
          report={report}
          row={picked}
          comparing={model.comparing}
          locale={locale}
          storeLink={storeLinks ? `/stores/${encodeURIComponent(ref)}` : null}
        />
      </div>
      {report.salesChangeAvailable ? (
        <SalesChangePanel
          key={ref}
          c={c}
          tenantId={tenantId}
          storeId={ref}
          storeName={picked.store.storeName}
          locale={locale}
        />
      ) : null}
      <Figures report={report} model={model} />
    </>
  );
}

/** The applied report: the URL's, else the classic default (the last 10 days, previous period). */
function appliedParams(search: URLSearchParams, today: string): ReportParams {
  return (
    paramsFromSearch(search) ?? {
      ...presetRange("last10", today),
      currency: DEFAULT_CURRENCY,
      compare: "previous_period",
    }
  );
}

export function InsightsStores({
  c,
  tenantId,
  today,
  locale,
  ask,
  storeLinks,
}: Readonly<{
  c: InsightsCopy;
  tenantId: string | null;
  today: string;
  locale: Locale;
  /** The Manager Ask mount (`adapter.salesAsk`); it renders nothing when not entitled (D5). */
  ask: ReactNode;
  /** The member may open the classic store page (`/stores`). */
  storeLinks: boolean;
}>): React.JSX.Element {
  const t = useT();
  const [search, setSearch] = useSearchParams();
  const params = appliedParams(search, today);
  const invalid = rangeProblem(params) !== null;
  const read = useSalesByStore(tenantId, invalid ? null : buildQuery(params));
  const write = (next: ReportParams) => setSearch(paramsToSearch(next));
  // One model per served report: the currency list and the report share it.
  const model = useMemo(() => (read.report ? reportModel(read.report) : null), [read.report]);
  const body = () => {
    if (invalid || !tenantId) return null;
    if (read.isLoading || (!read.report && !read.error)) {
      return <LoadingPanel label={c.loadingLabel} height={260} />;
    }
    if (read.error) return <Failure c={c} error={read.error} retry={read.retry} />;
    if (!read.report || !model) return null;
    // A new tenant starts a new report: the picked store does not carry over.
    return (
      <Report
        key={tenantId ?? ""}
        tenantId={tenantId}
        c={c}
        report={read.report}
        model={model}
        locale={locale}
        storeLinks={storeLinks}
      />
    );
  };
  return (
    <div className="d-stack">
      <RangeFilter
        c={c}
        range={{ from: params.from, to: params.to }}
        today={today}
        serverError={fieldError(read.error)}
        onApply={(range) => write({ ...params, ...range })}
      />
      <section className="d-panel d-ins-extra" aria-label={t("salesByStore.controls.label")}>
        <Controls
          params={params}
          currencies={currencyOptions(params.currency, model?.currencies ?? [])}
          onChange={write}
        />
      </section>
      {body()}
      <AskSlot slot={ask} label={c.askLabel} />
    </div>
  );
}
