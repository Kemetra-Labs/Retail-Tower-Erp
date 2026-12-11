import { type Locale, useT } from "@/i18n";
import type { MoneyFacts, SalesByStore, StoreSalesByStore } from "@/lib/sales-by-store-queries";
import {
  DAY_STATE_MARK,
  type DayCell,
  type ReportModel,
  type StoreRow,
  barWidth,
  isZeroAmount,
  percentOf,
} from "@/sales-core/storeLogic";
import { Link } from "react-router";
import { Amt } from "../sales/parts";
import { ScrollRegion } from "../table";
import { fmtAmount, fmtInt, shortDate } from "../today/format";
import type { InsightsCopy } from "./copy";

/**
 * RT-1782 the parts of Insights › Sales by store (RT-1748 plan, I2), rebuilt on the classic report's
 * shared logic (`sales-core/storeLogic`). Nothing here calculates (RT-1054 AI-13): an amount, rank,
 * share or change is printed as served; a share or change is the served ratio with its decimal point
 * moved in the string (`percentOf`); a bar's length is the served share (`barWidth`), and the bar is
 * decoration only, because the same rank, amount and share are words in the same row.
 */

/** Not available: a dash for the eye, words for a screen reader. */
function Dash(): React.JSX.Element {
  const t = useT();
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="d-sr">{t("salesByStore.notAvailable")}</span>
    </>
  );
}

/** `+6.40%` / `−25.00%`: the sign carries the direction, colour only repeats it. */
function Change({ ratio }: Readonly<{ ratio: string | null }>): React.JSX.Element {
  const t = useT();
  const p = percentOf(ratio);
  if (!p) {
    return (
      <span className="d-muted" title={t("salesByStore.delta.none")}>
        <span aria-hidden="true">—</span>
        <span className="d-sr">{t("salesByStore.delta.none")}</span>
      </span>
    );
  }
  const signs = { up: "+", down: "−", flat: "" } as const;
  const text = `${signs[p.direction]}${p.digits}%`;
  return (
    <span className={`d-ins-delta d-ins-delta--${p.direction}`}>
      <span dir="ltr" aria-hidden="true">
        {text}
      </span>
      <span className="d-sr">{t("salesByStore.delta.aria", { delta: text })}</span>
    </span>
  );
}

/** A served share as a percentage, no sign. */
function Share({ ratio }: Readonly<{ ratio: string | null }>): React.JSX.Element {
  const p = percentOf(ratio);
  return p ? <bdi dir="ltr" className="d-num">{`${p.digits}%`}</bdi> : <Dash />;
}

/** The count of a served fact, then one line per currency; currencies are never added. */
function FactLines({ facts }: Readonly<{ facts: MoneyFacts }>): React.JSX.Element {
  return (
    <>
      <span className="d-num">{fmtInt(facts.count)}</span>
      {facts.byCurrency.map((m) => (
        <div key={m.currencyCode}>
          <Amt value={m.total} code={m.currencyCode} />
        </div>
      ))}
    </>
  );
}

/** A word for a store that is not active. */
function StatusTag({
  status,
}: Readonly<{ status: StoreSalesByStore["storeStatus"] }>): React.JSX.Element | null {
  const t = useT();
  if (status === "active") return null;
  const key =
    status === "inactive" ? "salesByStore.status.inactive" : "salesByStore.status.deleted";
  return <span className="d-tag">{t(key)}</span>;
}

/** Under a store's name: no sales in this currency, or its rank in the previous period. */
function RankMove({ row, comparing }: Readonly<{ row: StoreRow; comparing: boolean }>) {
  const t = useT();
  if (!row.ranked) return <div className="d-muted">{t("salesByStore.noSales")}</div>;
  if (!comparing) return null;
  const before = row.store.baselineRank;
  return (
    <div className="d-muted">
      {before === null
        ? t("salesByStore.move.notRankedBefore")
        : t("salesByStore.move.was", { rank: fmtInt(before) })}
    </div>
  );
}

interface RankingProps {
  c: InsightsCopy;
  report: SalesByStore;
  model: ReportModel;
  pickedRef: string;
  onPick: (ref: string) => void;
}

function RankRow({
  c,
  report,
  row,
  comparing,
  picked,
  onPick,
}: Readonly<{
  c: InsightsCopy;
  report: SalesByStore;
  row: StoreRow;
  comparing: boolean;
  picked: boolean;
  onPick: (ref: string) => void;
}>) {
  const { store } = row;
  const r = store.ranking;
  return (
    <tr data-on={picked ? "" : undefined} data-leader={row.leader ? "" : undefined}>
      <td>
        {store.rank === null ? <Dash /> : <span className="d-num">{fmtInt(store.rank)}</span>}
      </td>
      <th scope="row">
        <button
          type="button"
          className="d-ins-pick"
          aria-pressed={picked}
          onClick={() => onPick(store.storeRef)}
        >
          <bdi>{store.storeName}</bdi>
          <span className="d-sr"> · {c.showStore}</span>
        </button>{" "}
        <StatusTag status={store.storeStatus} />
        <RankMove row={row} comparing={comparing} />
      </th>
      <td className="r">
        {row.ranked ? <Amt value={r.total} code={report.currency} /> : <Dash />}
      </td>
      <td>
        {row.ranked ? (
          <span className="d-ins-share">
            <Share ratio={r.share} />
            <span className="d-ins-track" aria-hidden="true">
              <i style={{ inlineSize: barWidth(r.share) }} />
            </span>
          </span>
        ) : null}
      </td>
      {comparing ? (
        <td className="r">
          {r.baselineTotal === null ? (
            <Dash />
          ) : (
            <Amt value={r.baselineTotal} code={report.currency} />
          )}{" "}
          {row.ranked ? <Change ratio={r.deltaRatio} /> : null}
        </td>
      ) : null}
      <td className="r">
        {row.ranked ? <span className="d-num">{fmtInt(r.count)}</span> : <Dash />}
      </td>
    </tr>
  );
}

/** Section 1: the ranking, ranked stores first, then the unranked ones (classic D-5). */
export function Ranking({ c, report, model, pickedRef, onPick }: Readonly<RankingProps>) {
  const t = useT();
  const title = t("salesByStore.rank.title");
  const rows = [...model.rows.filter((r) => r.ranked), ...model.rows.filter((r) => !r.ranked)];
  const mixed = rows.some((r) => r.ranked) && rows.some((r) => !r.ranked);
  return (
    <section className="d-panel" aria-labelledby="d-ins-rank-h">
      <div className="d-panel__h">
        <h2 id="d-ins-rank-h">{title}</h2>
      </div>
      <p className="d-muted d-ins-hint">
        {t(model.comparing ? "salesByStore.rank.hintCompare" : "salesByStore.rank.hint")}
      </p>
      <ScrollRegion caption={title}>
        <table className="d-table d-ins-table d-ins-rank">
          <caption className="d-sr">{`${title} (${report.currency})`}</caption>
          <thead>
            <tr>
              <th scope="col">{c.rankCol}</th>
              <th scope="col">{t("salesByStore.matrix.store")}</th>
              <th scope="col" className="r">
                {t("salesByStore.table.col.sales")}
              </th>
              <th scope="col">{c.shareCol}</th>
              {model.comparing ? (
                <th scope="col" className="r">
                  {t("salesByStore.table.col.baseline", { currency: report.currency })}
                </th>
              ) : null}
              <th scope="col" className="r">
                {c.countCol}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => [
              mixed && !row.ranked && rows[i - 1]?.ranked ? (
                <tr key="unranked-h" className="d-ins-subrow">
                  <th scope="colgroup" colSpan={model.comparing ? 6 : 5}>
                    {t("salesByStore.rank.unrankedHeading")}
                  </th>
                </tr>
              ) : null,
              <RankRow
                key={row.store.storeRef}
                c={c}
                report={report}
                row={row}
                comparing={model.comparing}
                picked={row.store.storeRef === pickedRef}
                onPick={onPick}
              />,
            ])}
          </tbody>
        </table>
      </ScrollRegion>
      {mixed ? <p className="d-muted d-ins-hint">{t("salesByStore.rank.unrankedNote")}</p> : null}
    </section>
  );
}

function MatrixCell({ cell, locale }: Readonly<{ cell: DayCell | undefined; locale: Locale }>) {
  const t = useT();
  if (!cell) return <td />;
  const mark = DAY_STATE_MARK[cell.state];
  return (
    <td
      className="r d-ins-cell"
      data-state={cell.state}
      data-zero={isZeroAmount(cell.total) ? "" : undefined}
    >
      <bdi className="d-num">{isZeroAmount(cell.total) ? "0" : fmtAmount(cell.total, 2)}</bdi>
      {cell.best ? (
        <>
          <span aria-hidden="true"> ★</span>
          <span className="d-sr"> {t("salesByStore.matrix.best")}</span>
        </>
      ) : null}
      {mark ? <span className="d-sr"> {t(mark)}</span> : null}
      <span className="d-sr"> {shortDate(cell.businessDate, locale)}</span>
    </td>
  );
}

/** Section 2: each store's received amount per business day, as served; words and a pattern, no ramp. */
export function Matrix({
  report,
  model,
  pickedRef,
  locale,
}: Readonly<{ report: SalesByStore; model: ReportModel; pickedRef: string; locale: Locale }>) {
  const t = useT();
  const title = t("salesByStore.matrix.title");
  return (
    <section className="d-panel" aria-labelledby="d-ins-matrix-h">
      <div className="d-panel__h">
        <h2 id="d-ins-matrix-h">{title}</h2>
        <span className="m">{report.currency}</span>
      </div>
      <p className="d-muted d-ins-hint">{t("salesByStore.matrix.hint")}</p>
      <ScrollRegion caption={title}>
        <table className="d-table d-ins-table d-ins-matrix">
          <caption className="d-sr">{`${t("salesByStore.matrix.caption")} (${report.currency})`}</caption>
          <thead>
            <tr>
              <th scope="col">{t("salesByStore.matrix.store")}</th>
              {report.days.map((d) => (
                <th key={d.businessDate} scope="col" className="r">
                  <bdi className="d-tnum">{shortDate(d.businessDate, locale)}</bdi>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {model.rows.map((row) => {
              const byDate = new Map(row.cells.map((cell) => [cell.businessDate, cell]));
              return (
                <tr
                  key={row.store.storeRef}
                  data-on={row.store.storeRef === pickedRef ? "" : undefined}
                >
                  <th scope="row">
                    <bdi>{row.store.storeName}</bdi>
                  </th>
                  {report.days.map((d) => (
                    <MatrixCell
                      key={d.businessDate}
                      cell={byDate.get(d.businessDate)}
                      locale={locale}
                    />
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollRegion>
      <p className="d-muted d-ins-hint">{t("salesByStore.matrix.legend")}</p>
    </section>
  );
}

/** One term of the panel's description list. */
function Line({ term, children }: Readonly<{ term: string; children: React.ReactNode }>) {
  return (
    <div className="d-ins-line">
      <dt>{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** The served comparison lines of the selected store, when comparing. */
function CompareLines({ report, row }: Readonly<{ report: SalesByStore; row: StoreRow }>) {
  const t = useT();
  const r = row.store.ranking;
  return (
    <>
      <Line term={t("salesByStore.panel.vsPrevious")}>
        <Change ratio={r.deltaRatio} />
      </Line>
      <Line term={t("salesByStore.panel.previousTotal")}>
        {r.baselineTotal === null ? (
          <Dash />
        ) : (
          <Amt value={r.baselineTotal} code={report.currency} />
        )}
      </Line>
    </>
  );
}

/** One line per business day: the served amount and the day's state in words. */
function StoreDays({
  days,
  code,
  locale,
}: Readonly<{ days: readonly DayCell[]; code: string; locale: Locale }>) {
  const t = useT();
  return (
    <>
      <h4 className="d-ins-subhead">{t("salesByStore.panel.days")}</h4>
      <ul className="d-ins-days">
        {days.map((d) => {
          const mark = DAY_STATE_MARK[d.state];
          return (
            <li key={d.businessDate}>
              <span>
                <bdi className="d-tnum">{shortDate(d.businessDate, locale)}</bdi>
                {mark ? <span className="d-tag d-ins-mark">{t(mark)}</span> : null}
              </span>
              <Amt value={d.total} code={code} />
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** The selected store: its served rank, total, share, average, facts, best day and days. */
export function StorePanel({
  report,
  row,
  comparing,
  locale,
  storeLink,
}: Readonly<{
  report: SalesByStore;
  row: StoreRow;
  comparing: boolean;
  locale: Locale;
  storeLink: string | null;
}>) {
  const t = useT();
  const { store } = row;
  const r = store.ranking;
  const code = report.currency;
  return (
    <section className="d-panel d-ins-store" aria-labelledby="d-ins-store-h">
      <div className="d-panel__h">
        <h2 id="d-ins-store-h">{t("salesByStore.panel.label")}</h2>
      </div>
      <div className="d-ins-daybody" aria-live="polite">
        <p className="d-muted">
          {store.rank === null
            ? t("salesByStore.panel.unranked")
            : t("salesByStore.panel.rank", { rank: fmtInt(store.rank) })}
        </p>
        <h3>
          <bdi>{store.storeName}</bdi> <StatusTag status={store.storeStatus} />
        </h3>
        <p className="d-ins-total">
          <Amt value={r.total} code={code} />
        </p>
        <p className="d-muted">
          {t.rich("salesByStore.panel.shareLine", {
            share: <Share ratio={r.share} />,
            count: <span className="d-num">{fmtInt(r.count)}</span>,
          })}
          {" · "}
          {t.rich("metrics.context.zone", { zone: <bdi dir="ltr">{store.storeTimezone}</bdi> })}
        </p>
        <dl className="d-ins-dl">
          {comparing ? <CompareLines report={report} row={row} /> : null}
          <Line term={t("salesByStore.panel.average")}>
            {r.averageSale === null ? (
              <Dash />
            ) : (
              <>
                <Amt value={r.averageSale} code={code} />{" "}
                <small className="d-muted">{t("salesByStore.panel.averageNote")}</small>
              </>
            )}
          </Line>
          <Line term={t("salesByStore.panel.returns")}>
            <FactLines facts={store.facts.returns} />
          </Line>
          <Line term={t("salesByStore.panel.voids")}>
            <FactLines facts={store.facts.voids} />
          </Line>
          <Line term={t("salesByStore.panel.legacyRefunds")}>
            <FactLines facts={store.facts.legacyRefunds} />
          </Line>
          <Line term={t("salesByStore.panel.bestDay")}>
            {r.bestDay === null ? (
              <Dash />
            ) : (
              <>
                <bdi className="d-tnum">{shortDate(r.bestDay.businessDate, locale)}</bdi>{" "}
                <Amt value={r.bestDay.total} code={code} />
              </>
            )}
          </Line>
        </dl>
        <StoreDays days={row.cells} code={code} locale={locale} />
        {storeLink ? (
          <Link className="d-btn d-btn--text" to={storeLink}>
            {t("salesByStore.panel.storeLink")}
          </Link>
        ) : null}
      </div>
    </section>
  );
}

function FigureRow({
  store,
  comparing,
  code,
}: Readonly<{ store: StoreSalesByStore; comparing: boolean; code: string }>) {
  const f = store.facts;
  return (
    <tr>
      <th scope="row">
        <bdi>{store.storeName}</bdi>
      </th>
      <td className="r">
        <FactLines facts={f.receivedSales} />
      </td>
      <td className="r">
        <FactLines facts={f.returns} />
      </td>
      <td className="r">
        <FactLines facts={f.voids} />
      </td>
      <td className="r">
        <FactLines facts={f.legacyRefunds} />
      </td>
      {comparing ? (
        <>
          <td className="r">
            {store.ranking.baselineTotal === null ? (
              <Dash />
            ) : (
              <Amt value={store.ranking.baselineTotal} code={code} />
            )}
          </td>
          <td className="r">
            <Change ratio={store.ranking.deltaRatio} />
          </td>
        </>
      ) : null}
    </tr>
  );
}

/** Section 3: the exact figures; the footer is the server's `rangeTotals`, never a sum of the rows. */
export function Figures({ report, model }: Readonly<{ report: SalesByStore; model: ReportModel }>) {
  const t = useT();
  const title = t("salesByStore.table.title");
  const totals = report.rangeTotals;
  return (
    <section className="d-panel" aria-labelledby="d-ins-figures-h">
      <div className="d-panel__h">
        <h2 id="d-ins-figures-h">{title}</h2>
      </div>
      <p className="d-muted d-ins-hint">{t("salesByStore.table.hint")}</p>
      <ScrollRegion caption={title}>
        <table className="d-table d-ins-table">
          <caption className="d-sr">{t("salesByStore.table.caption")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("salesByStore.table.col.store")}</th>
              <th scope="col" className="r">
                {t("salesByStore.table.col.sales")}
              </th>
              <th scope="col" className="r">
                {t("salesByStore.table.col.returns")}
              </th>
              <th scope="col" className="r">
                {t("salesByStore.table.col.voids")}
              </th>
              <th scope="col" className="r">
                {t("salesByStore.table.col.legacy")}
              </th>
              {model.comparing ? (
                <>
                  <th scope="col" className="r">
                    {t("salesByStore.table.col.baseline", { currency: report.currency })}
                  </th>
                  <th scope="col" className="r">
                    {t("salesByStore.table.col.change")}
                  </th>
                </>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {model.rows.map(({ store }) => (
              <FigureRow
                key={store.storeRef}
                store={store}
                comparing={model.comparing}
                code={report.currency}
              />
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">
                {t(
                  model.includesSoFar
                    ? "salesByStore.table.totalSoFar"
                    : "salesByStore.table.total",
                )}
              </th>
              <td className="r">
                <FactLines facts={totals.receivedSales} />
              </td>
              <td className="r">
                <FactLines facts={totals.returns} />
              </td>
              <td className="r">
                <FactLines facts={totals.voids} />
              </td>
              <td className="r">
                <FactLines facts={totals.legacyRefunds} />
              </td>
              {model.comparing ? (
                <>
                  <td className="r">
                    <Dash />
                  </td>
                  <td className="r">
                    <Dash />
                  </td>
                </>
              ) : null}
            </tr>
          </tfoot>
        </table>
      </ScrollRegion>
    </section>
  );
}
