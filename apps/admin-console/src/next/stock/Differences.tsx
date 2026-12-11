import { useOverviewSession } from "@/attention/useOverviewPanels";
import type { Locale } from "@/i18n";
import type {
  StockSnapshotStatus,
  StoreNegativeOnHandSummary,
} from "@/lib/stock-discrepancy-queries";
import { asOfTime, statusView } from "@/stock-core/stockDiscrepancyLogic";
import {
  type StockDiscrepancyError,
  useNegativeOnHandStores,
} from "@/stock-core/useStockDiscrepancies";
import { Link } from "react-router";
import { Ic } from "../icons";
import { ScrollRegion } from "../table";
import { useTodayCopy } from "../today/copy";
import { dateTimeLabel, fmtInt } from "../today/format";
import { Panel, ReadError } from "../today/parts";
import { Pill } from "../ui";
import type { StockCopy } from "./copy";
import { Loading, Note, Refused } from "./parts";

/**
 * RT-1733 Differences, store list (RT-1724 sections 4, 7 and F7): per store, the status of its
 * latest ERPNext snapshot and how many items are below zero in it. It never compares with the
 * Retail Tower ledger. A store without a snapshot reads "Unknown", never 0 and never clear.
 */
export function statusPill(
  c: StockCopy,
  status: StockSnapshotStatus["status"],
): { kind: "ok" | "warn" | "unknown"; text: string } {
  if (status === "fresh") return { kind: "ok", text: c.statusFresh };
  if (status === "stale") return { kind: "warn", text: c.statusStale };
  return { kind: "unknown", text: c.statusNone };
}

function AsOf({
  c,
  row,
  locale,
}: Readonly<{ c: StockCopy; row: StoreNegativeOnHandSummary; locale: Locale }>) {
  const asOf = asOfTime(row.snapshot);
  if (asOf) return <span className="d-tnum">{dateTimeLabel(asOf, locale)}</span>;
  return (
    <span className="d-muted">
      {row.snapshot.status === "no_warehouse_mapping" ? c.noMappingReason : c.noSnapshotReason}
    </span>
  );
}

function Count({ c, row }: Readonly<{ c: StockCopy; row: StoreNegativeOnHandSummary }>) {
  // `negativeItemCount` is 0 for a store with no snapshot, which means unknown (the contract).
  if (!statusView(row.snapshot.status).hasSnapshot)
    return <span className="d-muted">{c.unknown}</span>;
  return (
    <span className={row.negativeItemCount > 0 ? "d-crit d-num" : "d-num"}>
      {fmtInt(row.negativeItemCount)}
    </span>
  );
}

function Failure({
  c,
  error,
  retry,
}: Readonly<{ c: StockCopy; error: StockDiscrepancyError; retry: () => void }>) {
  const today = useTodayCopy();
  if (error.kind === "not-found") return <Refused c={c} label={c.tDiff} />;
  return (
    <section className="d-panel" aria-label={c.tDiff}>
      <ReadError c={today} requestId={error.requestId} retry={retry} />
    </section>
  );
}

export function Differences({
  c,
  locale,
}: Readonly<{ c: StockCopy; locale: Locale }>): React.JSX.Element {
  const session = useOverviewSession();
  const data = useNegativeOnHandStores({
    tenantId: session.tenantId,
    activeStoreId: session.activeStoreId,
  });
  if (data.isLoading) return <Loading c={c} height={260} />;
  if (data.error) return <Failure c={c} error={data.error} retry={data.refetch} />;
  return (
    <>
      <Note>{c.diffNote}</Note>
      <Panel id="d-stock-diff-h" title={c.tDiff} aside={c.diffSub}>
        {data.stores.length === 0 ? (
          <div className="d-empty">
            <h3>{c.noStoresTitle}</h3>
            <p>{c.noStoresBody}</p>
          </div>
        ) : (
          <ScrollRegion caption={c.tDiff}>
            <table className="d-table">
              <caption className="d-sr">{c.tDiff}</caption>
              <thead>
                <tr>
                  <th>{c.store}</th>
                  <th>{c.snapshot}</th>
                  <th className="d-hide-sm">{c.asOfCol}</th>
                  <th className="r">{c.itemsBelowZero}</th>
                  <th className="d-hide-sm">{c.request}</th>
                  <th>
                    <span className="d-sr">{c.openStore}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.stores.map((row) => {
                  const pill = statusPill(c, row.snapshot.status);
                  return (
                    <tr key={row.storeId}>
                      <td className="em">
                        <Link className="d-stock-link" to={`/next/stock/diff/${row.storeId}`}>
                          <bdi>{row.storeName}</bdi>
                        </Link>
                      </td>
                      <td>
                        <Pill kind={pill.kind}>{pill.text}</Pill>
                      </td>
                      <td className="d-hide-sm">
                        <AsOf c={c} row={row} locale={locale} />
                      </td>
                      <td className="r">
                        <Count c={c} row={row} />
                      </td>
                      <td className="d-hide-sm">
                        {row.snapshot.pendingRequest ? (
                          <Pill kind="info">{c.pending}</Pill>
                        ) : (
                          <span className="d-muted">{c.noPending}</span>
                        )}
                      </td>
                      <td>
                        <Link
                          className="d-btn d-btn--text d-btn--sm"
                          to={`/next/stock/diff/${row.storeId}`}
                        >
                          <span className="d-sr">
                            {c.openStore}: <bdi>{row.storeName}</bdi>
                          </span>
                          <Ic name="arrow" size="sm" flip />
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </ScrollRegion>
        )}
        {data.inlineError || data.hasMore ? (
          <div className="d-stock-foot">
            {data.inlineError ? (
              <button type="button" className="d-btn d-btn--sm" onClick={data.retryInline}>
                {c.retry}
              </button>
            ) : null}
            {data.hasMore ? (
              <button
                type="button"
                className="d-btn d-btn--sm"
                aria-disabled={data.isFetchingNextPage}
                onClick={() => !data.isFetchingNextPage && data.loadMore()}
              >
                {data.isFetchingNextPage ? c.loadingMore : c.loadMore}
              </button>
            ) : null}
          </div>
        ) : null}
      </Panel>
    </>
  );
}
