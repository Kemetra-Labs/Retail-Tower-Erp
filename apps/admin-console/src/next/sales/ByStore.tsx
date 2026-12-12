import {
  DEFAULT_STORE_DAYS,
  barWidth,
  buildQuery,
  defaultParams,
  percentOf,
  reportModel,
} from "@/sales-core/storeLogic";
import type { SaleScope } from "@/sales-core/useSales";
import { useSalesByStore } from "@/sales-core/useSalesByStore";
import { useMemo } from "react";
import { Link } from "react-router";
import { Ic } from "../icons";
import { ScrollRegion } from "../table";
import { fmtInt } from "../today/format";
import { Panel } from "../today/parts";
import type { SalesCopy } from "./copy";
import { Amt, FailurePanel, Loading } from "./parts";

/**
 * RT-1729 By store (RT-1723 section 4): the server's ranking of the stores in scope for the last ten
 * business days against the previous period of the same length, in one currency. No arithmetic on any
 * figure here (RT-1054 AC 2, AI-13): amounts, ranks, shares and deltas are printed as served, and a
 * static test scans this file for it. Each row opens that store's receipts.
 */
interface Props {
  c: SalesCopy;
  scope: SaleScope;
  /** The date a store's receipts open on. */
  /** The shell's active store: Receipts reads it and ignores a `store` in the URL. */
  activeStoreId: string | null;
  receiptsDate: string;
  clock: number;
}

function useParams(clock: number) {
  // `clock` only forces a new "today" after Refresh; its value is not read.
  // biome-ignore lint/correctness/useExhaustiveDependencies: recompute on Refresh
  return useMemo(() => {
    const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return defaultParams(device ? ["UTC", device] : ["UTC"]);
  }, [clock]);
}

function Delta({ ratio, c }: Readonly<{ ratio: string | null; c: SalesCopy }>): React.JSX.Element {
  const p = percentOf(ratio);
  if (!p) return <span className="d-muted">—</span>;
  const sign = p.direction === "up" ? "+" : p.direction === "down" ? "−" : "";
  return (
    <bdi dir="ltr" className={`d-sales-delta d-sales-delta--${p.direction}`} title={c.previous}>
      {`${sign}${p.digits}%`}
    </bdi>
  );
}

/**
 * With an active store Receipts reads that store and ignores the URL's, so the arrow is offered only on
 * that store's row: any other would land on a different store than the row it sits on.
 */
export function receiptsOpenable(active: string | null, storeRef: string): boolean {
  return active === null || active.toLowerCase() === storeRef.toLowerCase();
}

export function ByStore({
  c,
  scope,
  activeStoreId,
  receiptsDate,
  clock,
}: Readonly<Props>): React.JSX.Element {
  const params = useParams(clock);
  const read = useSalesByStore(scope.tenantId, buildQuery(params));
  if (read.isLoading) return <Loading c={c} height={260} />;
  if (read.error) {
    if (read.error.kind === "scope-too-large") {
      return (
        <section className="d-panel d-sales-refused" role="alert" aria-label={c.tStores}>
          <p className="d-muted">{c.scopeTooLarge}</p>
        </section>
      );
    }
    return <FailurePanel c={c} failure={read.error} retry={read.retry} label={c.tStores} />;
  }
  if (!read.report) return <Loading c={c} height={260} />;
  const report = read.report;
  const model = reportModel(report);
  const empty = model.rows.every((r) => !r.ranked);
  const link = (ref: string) =>
    `/next/sales/receipts?${new URLSearchParams({ store: ref, date: receiptsDate }).toString()}`;
  return (
    <Panel
      id="d-sales-stores-h"
      title={c.tStores}
      aside={
        <>
          {c.byStoreSub} · {c.oneCurrency(report.currency)}{" "}
          <Link className="d-btn d-btn--sm d-btn--text" to="/next/insights/stores">
            {c.fullReport}
            <Ic name="arrow" size="sm" flip />
          </Link>
        </>
      }
    >
      {empty ? (
        <div className="d-empty">
          <h3>{c.noSalesTitle}</h3>
          <p>{c.noSalesBodyStores(DEFAULT_STORE_DAYS)}</p>
        </div>
      ) : null}
      <ScrollRegion caption={c.tStores} className="d-sales-tablewrap">
        <table className="d-table">
          <caption className="d-sr">{c.tStores}</caption>
          <thead>
            <tr>
              <th>{c.rank}</th>
              <th>{c.store}</th>
              <th className="r">{c.sales}</th>
              <th className="d-hide-sm">
                <span className="d-sr">%</span>
              </th>
              <th className="r d-hide-sm">{c.previous}</th>
              <th className="r">{c.receipts}</th>
              <th>
                <span className="d-sr">{c.openStoreReceipts}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {model.rows.map((row) => {
              const { store } = row;
              return (
                <tr key={store.storeRef}>
                  <td>
                    <span className="d-num">{store.rank === null ? "—" : fmtInt(store.rank)}</span>
                  </td>
                  <td className="em">
                    <bdi>{store.storeName}</bdi>
                    {row.ranked ? null : <div className="d-muted">{c.unranked}</div>}
                  </td>
                  <td className="r em">
                    {row.ranked ? (
                      <Amt value={store.ranking.total} code={report.currency} decimals={0} />
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="d-hide-sm">
                    {row.ranked ? (
                      <span className="d-sales-track" aria-hidden="true">
                        <i style={{ inlineSize: barWidth(store.ranking.share) }} />
                      </span>
                    ) : null}
                  </td>
                  <td className="r d-hide-sm">
                    {row.ranked && store.ranking.baselineTotal ? (
                      <>
                        <Amt
                          value={store.ranking.baselineTotal}
                          code={report.currency}
                          decimals={0}
                        />{" "}
                        <Delta ratio={store.ranking.deltaRatio} c={c} />
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="r">
                    <span className="d-num">{row.ranked ? fmtInt(store.ranking.count) : "—"}</span>
                  </td>
                  <td>
                    {receiptsOpenable(activeStoreId, store.storeRef) ? (
                      <Link className="d-btn d-btn--text d-btn--sm" to={link(store.storeRef)}>
                        <span className="d-sr">{c.openStoreReceipts}: </span>
                        <Ic name="arrow" size="sm" flip />
                      </Link>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollRegion>
    </Panel>
  );
}
